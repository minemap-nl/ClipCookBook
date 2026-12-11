export interface RecipeIngredient {
    id?: string;
    name: string;
    amount: number | null;
    unit: string | null;
}

export interface RecipeStep {
    id?: string;
    description: string;
    order?: number;
}

export interface RecipeItem {
    id: string;
    title: string;
    description: string | null;
    tags: string | null;
    originalUrl: string | null;
    videoPath: string | null;
    thumbnailPath: string | null;
    originalThumbnail: string | null;
    suggestedThumbnails: string | null;
    media: string | null;
    portions: number;
    isFavorite?: boolean;
    notes?: string | null;
    prepTimeMinutes?: number | null;
    cookTimeMinutes?: number | null;
    lastCookedAt?: string | null;
    createdAt?: string;
    updatedAt?: string;
    ingredients?: RecipeIngredient[];
    steps?: RecipeStep[];
}

export interface ImportJobItem {
    id: string;
    url: string;
    deepSearch: boolean;
    status: 'PENDING' | 'PROCESSING' | 'RETRY_SCHEDULED' | 'COMPLETED' | 'ERROR' | string;
    message: string;
    recipeId: string | null;
    error: string | null;
    errorCode?: string | null;
    retryCount?: number;
    maxRetries?: number;
    nextRetryAt?: string | null;
    lastAttemptAt?: string | null;
    createdAt: string;
    updatedAt: string;
}

export type RecipeSortMode = 'newest' | 'title' | 'favorites' | 'least-recent';
