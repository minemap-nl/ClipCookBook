import { describe, expect, test } from 'bun:test';
import {
    buildRecipeMediaList,
    buildShoppingListEntries,
    filterAndSortRecipes,
    formatDurationLabel,
    formatScaledAmount,
    formatShoppingListText,
} from './recipe-helpers';
import type { RecipeItem } from '@/types/recipe';

const sampleRecipes: RecipeItem[] = [
    {
        id: 'r1',
        title: 'Tomatensoep',
        description: 'Ouderwetse soep',
        tags: 'Soep, Diner',
        originalUrl: null,
        videoPath: '/api/v/vid1',
        thumbnailPath: '/api/thumbnail/t1.jpg',
        originalThumbnail: null,
        suggestedThumbnails: null,
        media: '/api/thumbnail/m1.jpg, /api/v/vid1',
        portions: 4,
        isFavorite: false,
        notes: 'Extra basilicum toevoegen',
        lastCookedAt: '2026-12-01T18:00:00.000Z',
        createdAt: '2026-11-01T10:00:00.000Z',
        ingredients: [
            { name: 'tomaat', amount: 500, unit: 'gram' },
            { name: 'ui', amount: 2, unit: '' },
        ],
    },
    {
        id: 'r2',
        title: 'Appeltaart',
        description: 'Klassieke taart',
        tags: 'Bakken, Zoet',
        originalUrl: null,
        videoPath: null,
        thumbnailPath: null,
        originalThumbnail: null,
        suggestedThumbnails: null,
        media: null,
        portions: 8,
        isFavorite: true,
        notes: null,
        lastCookedAt: null,
        createdAt: '2026-12-05T10:00:00.000Z',
        ingredients: [
            { name: 'tomaat', amount: 250, unit: 'gram' },
            { name: 'appel', amount: 6, unit: '' },
        ],
    },
];

describe('recipe-helpers smoke tests', () => {
    test('formatScaledAmount scales integers and decimals properly', () => {
        expect(formatScaledAmount(500, 4, 2)).toBe('250');
        expect(formatScaledAmount(1, 4, 6, true)).toBe('1,5');
        expect(formatScaledAmount(1, 4, 6, false)).toBe('1.5');
        expect(formatScaledAmount(null, 4, 6)).toBe('');
    });

    test('buildRecipeMediaList deduplicates, pins primary video, and falls back to cover photo when no video/media exists', () => {
        expect(
            buildRecipeMediaList({
                media: '/api/thumbnail/a.jpg',
                videoPath: '/api/v/v1',
                thumbnailPath: '/api/thumbnail/cover.jpg',
                originalThumbnail: '/api/thumbnail/orig.jpg',
            })
        ).toEqual(['/api/v/v1', '/api/thumbnail/a.jpg']);
        expect(buildRecipeMediaList(sampleRecipes[0])).toEqual(['/api/thumbnail/m1.jpg', '/api/v/vid1']);
        // Photo-only / website recipe without video or media falls back to originalThumbnail -> thumbnailPath
        expect(
            buildRecipeMediaList({
                media: null,
                videoPath: null,
                thumbnailPath: '/api/thumbnail/cover.jpg',
                originalThumbnail: '/api/thumbnail/orig.jpg',
            })
        ).toEqual(['/api/thumbnail/orig.jpg']);
        expect(
            buildRecipeMediaList({
                media: null,
                videoPath: null,
                thumbnailPath: '/api/thumbnail/cover.jpg',
                originalThumbnail: null,
            })
        ).toEqual(['/api/thumbnail/cover.jpg']);
    });

    test('buildShoppingListEntries merges matching ingredients with scaled portions', () => {
        const entries = buildShoppingListEntries(sampleRecipes, { r1: 2, r2: 8 });
        // r1 scaled to 2/4 = 0.5 -> 250g tomaat + 1 ui; r2 stays 8/8 -> 250g tomaat + 6 appel
        const tomaat = entries.find((e) => e.name === 'Tomaat');
        expect(tomaat?.amount).toBe(500);
        expect(tomaat?.label).toBe('500 gram Tomaat');

        const text = formatShoppingListText(entries, true);
        expect(text).toContain('Boodschappenlijst');
        expect(text).toContain('- 500 gram Tomaat');
        expect(text).toContain('- 1 Ui');
    });

    test('filterAndSortRecipes searches notes/descriptions and sorts by favorites / least-recent / title', () => {
        expect(filterAndSortRecipes(sampleRecipes, { search: 'basilicum', selectedTags: [] }).map((r) => r.id)).toEqual([
            'r1',
        ]);
        expect(
            filterAndSortRecipes(sampleRecipes, { search: '', selectedTags: [], favoritesOnly: true }).map((r) => r.id)
        ).toEqual(['r2']);
        expect(
            filterAndSortRecipes(sampleRecipes, { search: '', selectedTags: [], sortBy: 'title' }).map((r) => r.id)
        ).toEqual(['r2', 'r1']);
        expect(
            filterAndSortRecipes(sampleRecipes, { search: '', selectedTags: [], sortBy: 'least-recent' }).map((r) => r.id)
        ).toEqual(['r2', 'r1']);
    });

    test('formatDurationLabel formats minutes and hours cleanly', () => {
        expect(formatDurationLabel(15, 20, true)).toBe('35 min');
        expect(formatDurationLabel(30, 60, true)).toBe('1u 30m');
        expect(formatDurationLabel(0, 120, false)).toBe('2 hr');
        expect(formatDurationLabel(null, null, true)).toBeNull();
    });
});
