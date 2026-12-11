import type { RecipeItem, RecipeSortMode } from '@/types/recipe';

export function isVideoMediaUrl(url: string): boolean {
    return url.includes('/api/v/') || /\.(mp4|mov|webm)$/i.test(url) || url.startsWith('data:video');
}

/** Formats a scaled ingredient quantity cleanly for Dutch/English display. */
export function formatScaledAmount(
    amount: number | null,
    originalPortions: number,
    targetPortions: number,
    useCommaDecimal = true
): string {
    if (amount === null || !Number.isFinite(amount)) return '';
    if (!originalPortions || originalPortions <= 0) return String(amount);
    const scaled = (amount / originalPortions) * targetPortions;
    if (Number.isInteger(scaled)) return String(scaled);
    const formatted = scaled.toFixed(1).replace(/\.0$/, '');
    return useCommaDecimal ? formatted.replace('.', ',') : formatted;
}

/**
 * Builds deduplicated recipe media list with the primary video pinned first when present.
 * When a recipe has no video or gallery media (e.g. Instagram photo post or website import),
 * falls back to `originalThumbnail` (or `thumbnailPath`) so the recipe detail/share page always
 * displays available photo media.
 */
export function buildRecipeMediaList(
    recipe: Pick<RecipeItem, 'media' | 'videoPath' | 'originalThumbnail' | 'thumbnailPath'> | null | undefined
): string[] {
    if (!recipe) return [];
    const media = recipe.media
        ? recipe.media
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean)
        : [];
    if (recipe.videoPath && !media.includes(recipe.videoPath)) {
        media.unshift(recipe.videoPath);
    }
    if (media.length === 0) {
        const fallbackPhoto = recipe.originalThumbnail || recipe.thumbnailPath;
        if (fallbackPhoto) {
            media.push(fallbackPhoto);
        }
    }
    return Array.from(new Set(media));
}

export interface ShoppingListEntry {
    key: string;
    label: string;
    amount: number | null;
    unit: string;
    name: string;
}

/** Aggregates scaled ingredients across selected recipes into a sorted shopping list. */
export function buildShoppingListEntries(
    recipes: RecipeItem[],
    portionsById: Record<string, number>
): ShoppingListEntry[] {
    const map = new Map<string, { amount: number | null; unit: string; name: string }>();

    for (const r of recipes) {
        const originalPortion = r.portions || 4;
        const targetPortion = portionsById[r.id] || originalPortion;
        const multiplier = targetPortion / originalPortion;

        for (const ing of r.ingredients || []) {
            const cleanName = ing.name.trim();
            if (!cleanName) continue;
            const stdName = cleanName.toLowerCase();
            const stdUnit = (ing.unit || '').trim().toLowerCase();
            const key = `${stdName}|${stdUnit}`;
            const amountToAdd = ing.amount !== null && Number.isFinite(ing.amount) ? ing.amount * multiplier : null;

            const existing = map.get(key);
            if (existing) {
                map.set(key, {
                    amount:
                        existing.amount !== null || amountToAdd !== null
                            ? (existing.amount ?? 0) + (amountToAdd ?? 0)
                            : null,
                    unit: existing.unit || ing.unit?.trim() || '',
                    name: existing.name,
                });
            } else {
                map.set(key, {
                    amount: amountToAdd,
                    unit: ing.unit?.trim() || '',
                    name: cleanName.charAt(0).toUpperCase() + cleanName.slice(1),
                });
            }
        }
    }

    return Array.from(map.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, val]) => {
            let amountStr = '';
            if (val.amount !== null && val.amount > 0) {
                const rounded = Math.round(val.amount * 100) / 100;
                amountStr = `${rounded} `;
            }
            const unitStr = val.unit ? `${val.unit} ` : '';
            return {
                key,
                amount: val.amount,
                unit: val.unit,
                name: val.name,
                label: `${amountStr}${unitStr}${val.name}`.trim(),
            };
        });
}

export function formatShoppingListText(entries: ShoppingListEntry[], isNL: boolean): string {
    const header = isNL ? 'Boodschappenlijst\n\n' : 'Shopping list\n\n';
    return header + entries.map((e) => `- ${e.label}`).join('\n') + (entries.length > 0 ? '\n' : '');
}

/** Filters and sorts recipes by search text (title, description, notes, ingredients, tags), tags, favorites, and sort mode. */
export function filterAndSortRecipes(
    recipes: RecipeItem[],
    opts: {
        search: string;
        selectedTags: string[];
        favoritesOnly?: boolean;
        sortBy?: RecipeSortMode;
    }
): RecipeItem[] {
    const s = opts.search.trim().toLowerCase();
    const filtered = recipes.filter((r) => {
        if (opts.favoritesOnly && !r.isFavorite) return false;

        let textMatch = true;
        if (s) {
            const inTitle = r.title.toLowerCase().includes(s);
            const inDesc = r.description?.toLowerCase().includes(s) ?? false;
            const inNotes = r.notes?.toLowerCase().includes(s) ?? false;
            const inTags = r.tags?.toLowerCase().includes(s) ?? false;
            const inIngredients = r.ingredients?.some((i) => i.name.toLowerCase().includes(s)) ?? false;
            textMatch = inTitle || inDesc || inNotes || inTags || inIngredients;
        }

        let tagsMatch = true;
        if (opts.selectedTags.length > 0) {
            if (!r.tags) {
                tagsMatch = false;
            } else {
                const recipeTags = r.tags.split(',').map((t) => t.trim().toLowerCase());
                tagsMatch = opts.selectedTags.every((t) => recipeTags.includes(t.toLowerCase()));
            }
        }

        return textMatch && tagsMatch;
    });

    const sortBy = opts.sortBy ?? 'newest';
    const sorted = [...filtered];

    if (sortBy === 'title') {
        sorted.sort((a, b) => a.title.localeCompare(b.title));
    } else if (sortBy === 'favorites') {
        sorted.sort((a, b) => {
            const favDiff = Number(Boolean(b.isFavorite)) - Number(Boolean(a.isFavorite));
            if (favDiff !== 0) return favDiff;
            return (b.createdAt || '').localeCompare(a.createdAt || '');
        });
    } else if (sortBy === 'least-recent') {
        // Recipes never cooked or cooked longest ago come first
        sorted.sort((a, b) => {
            const ta = a.lastCookedAt ? new Date(a.lastCookedAt).getTime() : 0;
            const tb = b.lastCookedAt ? new Date(b.lastCookedAt).getTime() : 0;
            if (ta !== tb) return ta - tb;
            return (b.createdAt || '').localeCompare(a.createdAt || '');
        });
    } else {
        sorted.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
    }

    return sorted;
}

export function formatDurationLabel(
    prepMinutes: number | null | undefined,
    cookMinutes: number | null | undefined,
    isNL: boolean
): string | null {
    const total = (prepMinutes || 0) + (cookMinutes || 0);
    if (total <= 0) return null;
    if (total < 60) return `${total} min`;
    const hours = Math.floor(total / 60);
    const mins = total % 60;
    const hLabel = isNL ? 'u' : 'h';
    return mins > 0 ? `${hours}${hLabel} ${mins}m` : `${hours} ${isNL ? 'uur' : 'hr'}`;
}
