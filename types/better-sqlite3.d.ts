declare module 'better-sqlite3' {
    interface BetterSqliteDatabase {
        backup(destination: string): Promise<{ totalPages: number; remainingPages: number }>;
        close(): void;
    }
    interface BetterSqliteConstructor {
        new (filename: string, options?: { readonly?: boolean; fileMustExist?: boolean }): BetterSqliteDatabase;
    }
    const Database: BetterSqliteConstructor;
    export default Database;
}
