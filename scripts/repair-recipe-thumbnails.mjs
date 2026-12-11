import 'dotenv/config';
import path from 'path';
import fs from 'fs';
import { randomUUID } from 'crypto';
import { prisma } from '../lib/prisma.ts';
import { rankThumbnailCandidatesAI } from '../lib/thumbnail-ai.ts';
import { cropImageToCover } from '../lib/ffmpeg.ts';
import { repairLegacySquashedThumbnails } from '../lib/thumbnail-repair.ts';

const arg = process.argv[2];
if (!arg) {
    console.error('Usage: bun run scripts/repair-recipe-thumbnails.mjs <recipeId | --all>');
    process.exit(1);
}

if (arg === '--all') {
    const result = await repairLegacySquashedThumbnails();
    console.log('Batch thumbnail repair complete:', result);
    await prisma.$disconnect();
    process.exit(0);
}

const recipeId = arg;
const recipe = await prisma.recipe.findUnique({ where: { id: recipeId } });
if (!recipe) {
    console.error('Recipe not found:', recipeId);
    process.exit(1);
}

// Always prefer the uncropped originalThumbnail over a previously cropped thumbnailPath!
const preferredThumbUrl =
    recipe.originalThumbnail && !recipe.originalThumbnail.includes('ai-cover-')
        ? recipe.originalThumbnail
        : recipe.thumbnailPath;

const thumbFile = preferredThumbUrl?.replace(/^\/api\/thumbnail\//, '').replace(/^\/thumbnails\//, '');
if (!thumbFile) {
    console.error('Recipe has no thumbnail path');
    process.exit(1);
}

const thumbPath = path.join(process.cwd(), 'public', 'thumbnails', thumbFile);
if (!fs.existsSync(thumbPath)) {
    console.error('Thumbnail file missing:', thumbPath);
    process.exit(1);
}

const repairId = randomUUID();
const thumbsDir = path.join(process.cwd(), 'public', 'thumbnails');
const orderedAiCandidates = [{ index: 0, filePath: thumbPath }];

console.log('Ranking thumbnail candidates with AI...');
const top = await rankThumbnailCandidatesAI({
    recipeTitle: recipe.title,
    recipeDescription: recipe.description,
    candidates: orderedAiCandidates,
});

if (top.length === 0) {
    console.error('AI returned no candidates');
    process.exit(1);
}

let finalThumbnail = recipe.thumbnailPath;
const suggested = [];
const originalImportedThumbnail = recipe.originalThumbnail || recipe.thumbnailPath;

for (let rank = 0; rank < top.slice(0, 3).length; rank++) {
    const item = top[rank];
    const inputCandidate = orderedAiCandidates.find((c) => c.index === item.index);
    if (!inputCandidate) continue;

    const outName = `cover-v2-${repairId}-${rank}.jpg`;
    const outPath = path.join(thumbsDir, outName);
    await cropImageToCover(inputCandidate.filePath, outPath, item.crop);
    const outUrl = `/api/thumbnail/${outName}`;

    if (rank === 0) {
        finalThumbnail = outUrl;
    } else {
        suggested.push(outUrl);
    }
}

const suggestionPool = [
    ...suggested,
    ...(originalImportedThumbnail && !originalImportedThumbnail.includes('ai-cover-') ? [originalImportedThumbnail] : []),
];
const aiSuggestedThumbUrls = Array.from(
    new Set(suggestionPool.filter((url) => url && url !== finalThumbnail))
).slice(0, 3);

await prisma.recipe.update({
    where: { id: recipeId },
    data: {
        thumbnailPath: finalThumbnail,
        originalThumbnail: originalImportedThumbnail,
        suggestedThumbnails: aiSuggestedThumbUrls.length > 0 ? aiSuggestedThumbUrls.join(',') : null,
    },
});

console.log('Updated recipe:', recipeId);
console.log('thumbnailPath:', finalThumbnail);
console.log('suggestedThumbnails:', aiSuggestedThumbUrls.join(',') || '(none)');

await prisma.$disconnect();
