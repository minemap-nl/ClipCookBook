import { NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { getSmtpTransporter } from '@/lib/smtp';
import { isTrustedAdminRequest } from '@/lib/request-trust';

const EMAIL_RE = /^[^\s@,;<>()]+@[^\s@,;<>()]+\.[^\s@,;<>()]+$/;

function escapeHtml(value: string | number | null | undefined): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function POST(req: Request) {
  const trust = await isTrustedAdminRequest(req);
  if (!trust.ok) {
    return NextResponse.json({ error: 'Niet geautoriseerd' }, { status: 401 });
  }

  try {
    const { recipeId, targetEmail } = await req.json();
    if (!recipeId || typeof recipeId !== 'string' || !targetEmail || typeof targetEmail !== 'string') {
      return NextResponse.json({ error: 'Missende gegevens' }, { status: 400 });
    }

    const cleanEmail = targetEmail.trim();
    if (cleanEmail.length > 254 || !EMAIL_RE.test(cleanEmail)) {
      return NextResponse.json({ error: 'Ongeldig e-mailadres' }, { status: 400 });
    }

    const recipe = await prisma.recipe.findUnique({
      where: { id: recipeId },
      include: { ingredients: true, steps: { orderBy: { order: 'asc' } } },
    });

    if (!recipe) return NextResponse.json({ error: 'Recept niet gevonden' }, { status: 404 });

    const transporter = getSmtpTransporter();

    const ingredientsHtml = recipe.ingredients
      .map(
        (i) =>
          `<li style="padding: 4px 0;">${escapeHtml(i.amount ?? '')} ${escapeHtml(i.unit ?? '')} ${escapeHtml(i.name)}</li>`
      )
      .join('');

    const stepsHtml = recipe.steps
      .map((s) => `<li style="padding: 6px 0; line-height: 1.5;">${escapeHtml(s.description)}</li>`)
      .join('');

    const appName = process.env.APP_NAME || 'ClipCookBook';
    const baseUrl = (process.env.APP_URL || 'http://localhost:3000').replace(/\/+$/, '');
    const shareLink = `${baseUrl}/share/${encodeURIComponent(recipe.id)}`;

    const safeTitle = escapeHtml(recipe.title);
    const safeAppName = escapeHtml(appName);
    const safePortions = escapeHtml(recipe.portions);

    const html = `
      <div style="font-family: 'Poppins', sans-serif; background-color: #F8F9FA; color: #222222; padding: 40px 20px; max-width: 600px; margin: 0 auto; border: 1px solid #EAEAEA; box-shadow: 0 4px 15px rgba(0,0,0,0.05); border-radius: 20px;">
        <div style="text-align: center; margin-bottom: 30px;">
          <h1 style="color: #FF5A5F; margin: 0; font-size: 28px;">${safeTitle}</h1>
          <p style="color: #FFB400; margin-top: 5px; font-weight: 500;">Vers uit de keuken van ${safeAppName}</p>
        </div>
        
        <div style="background-color: #FFFFFF; padding: 20px; border-radius: 12px; margin-bottom: 20px;">
          <h3 style="color: #FF5A5F; border-bottom: 2px solid #EAEAEA; padding-bottom: 8px; margin-top: 0;">Boodschappenlijstje (voor ${safePortions} personen)</h3>
          <ul style="list-style-type: square; color: #555555;">
            ${ingredientsHtml}
          </ul>
        </div>

        <div style="background-color: #FFFFFF; padding: 20px; border-radius: 12px; margin-bottom: 20px;">
          <h3 style="color: #FF5A5F; border-bottom: 2px solid #EAEAEA; padding-bottom: 8px; margin-top: 0;">Bereidingswijze</h3>
          <ol style="color: #555555; padding-left: 20px;">
            ${stepsHtml}
          </ol>
        </div>
        
        <div style="text-align: center; margin: 30px 0;">
          <a href="${escapeHtml(shareLink)}" style="display: inline-block; background-color: #FF5A5F; color: #ffffff; text-decoration: none; padding: 14px 28px; border-radius: 12px; font-weight: 600; font-size: 16px;">Bekijk Video en Recept Online</a>
        </div>

        <div style="margin-top: 40px; font-size: 0.9em; text-align: center; color: #888888;">
          <p>Verzonden via <strong style="color: #FF5A5F;">${safeAppName}</strong>.</p>
        </div>
      </div>
    `;

    const cleanSubjectTitle = recipe.title.replace(/[\r\n]+/g, ' ').slice(0, 120);

    await transporter.sendMail({
      from: `"${appName.replace(/["\r\n]/g, '')}" <${process.env.SMTP_USER}>`,
      to: cleanEmail,
      subject: `Recept: ${cleanSubjectTitle}`,
      html,
    });

    return NextResponse.json({ success: true });
  } catch (e) {
    console.error('SMTP ERROR DETAILS:', e);
    return NextResponse.json({ error: 'E-mail kon niet worden verzonden' }, { status: 500 });
  }
}
