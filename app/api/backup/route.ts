import { NextResponse } from 'next/server';
import fs from 'fs/promises';
import path from 'path';
import Database from 'better-sqlite3';
import { isTrustedAdminRequest } from '@/lib/request-trust';

export async function POST(req: Request) {
    const trust = await isTrustedAdminRequest(req);
    if (!trust.ok) {
        return NextResponse.json({ error: 'Niet geautoriseerd' }, { status: 401 });
    }

    try {
        const dbUrl = process.env.DATABASE_URL || 'file:./dev.db';
        const strippedPath = dbUrl.replace(/^file:/, '');
        const dbPath = path.resolve(/*turbopackIgnore: true*/ process.cwd(), strippedPath);

        const backupDir = path.join(process.cwd(), 'backups');
        const dateStr = new Date().toISOString().replace(/[:.]/g, '-');
        const fileName = `dev-${dateStr}.sqlite`;
        const backupPath = path.join(backupDir, fileName);

        await fs.mkdir(backupDir, { recursive: true });

        // Use SQLite online backup API so WAL-mode writes never corrupt the snapshot
        try {
            const sourceDb = new Database(dbPath, { readonly: true });
            try {
                await sourceDb.backup(backupPath);
            } finally {
                sourceDb.close();
            }
        } catch {
            await fs.copyFile(dbPath, backupPath);
        }

        // Keep only the last 14 manual/auto backups to prevent disk exhaustion
        const files = await fs.readdir(backupDir);
        const sqliteFiles = files.filter((f) => f.endsWith('.sqlite')).sort();
        if (sqliteFiles.length > 14) {
            for (const f of sqliteFiles.slice(0, sqliteFiles.length - 14)) {
                await fs.unlink(path.join(backupDir, f)).catch(() => {});
            }
        }

        return NextResponse.json({ success: true, message: 'Backup is succesvol vastgelegd', file: fileName });
    } catch (e) {
        console.error('[Backup] Manual backup failed:', e);
        return NextResponse.json({ error: 'Mislukt om database te back-uppen' }, { status: 500 });
    }
}
