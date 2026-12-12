function isMissingTableError(e: unknown): boolean {
    if (!e || typeof e !== 'object') return false;
    const code = (e as { code?: unknown }).code;
    const msg = e instanceof Error ? e.message : String(e);
    return code === 'P2021' || /table .* does not exist/i.test(msg);
}

let cronStarted = false;
let warnedMissingTables = false;

function logDbStartupError(label: string, e: unknown) {
    if (isMissingTableError(e)) {
        if (!warnedMissingTables) {
            warnedMissingTables = true;
            console.warn(
                '[Startup] Database tables do not exist yet — run "bunx prisma db push" to initialize the SQLite database.'
            );
        }
        return;
    }
    console.error(label, e);
}

export async function register() {
    if (process.env.NEXT_RUNTIME === 'nodejs' && !cronStarted) {
        cronStarted = true;

        const fs = await import('fs/promises');
        const path = await import('path');

        const autoBackup = process.env.AUTO_BACKUP === 'true';
        if (autoBackup) {
            console.log('[Cron] Auto backups are ENABLED. Running every 24 hours.');

            const doBackup = async () => {
                const { clearBackupFailureAlertFlag, maybeSendBackupFailureAlert } = await import(
                    './lib/backup-failure-alert'
                );
                try {
                    const dbUrl = process.env.DATABASE_URL || 'file:./dev.db';
                    const strippedPath = dbUrl.replace(/^file:/, '');
                    const dbPath = path.resolve(/*turbopackIgnore: true*/ process.cwd(), strippedPath);

                    const backupDir = path.join(process.cwd(), 'backups');
                    const dateStr = new Date().toISOString().replace(/[:.]/g, '-');
                    const backupPath = path.join(backupDir, `dev-${dateStr}.sqlite`);

                    await fs.mkdir(backupDir, { recursive: true });

                    // Prefer SQLite online backup API so WAL-mode writes never corrupt snapshots
                    try {
                        const Database = (await import('better-sqlite3')).default;
                        const sourceDb = new Database(dbPath, { readonly: true });
                        try {
                            await sourceDb.backup(backupPath);
                        } finally {
                            sourceDb.close();
                        }
                    } catch {
                        await fs.copyFile(dbPath, backupPath);
                    }

                    console.log(`[Cron] Auto backup completed successfully: ${backupPath}`);
                    await clearBackupFailureAlertFlag();

                    // Keep only last 7 backups to prevent unlimited disk usage
                    const files = await fs.readdir(backupDir);
                    const sqliteFiles = files.filter((f) => f.endsWith('.sqlite')).sort();
                    if (sqliteFiles.length > 7) {
                        const toDelete = sqliteFiles.slice(0, sqliteFiles.length - 7);
                        for (const f of toDelete) {
                            await fs.unlink(path.join(backupDir, f)).catch(() => {});
                        }
                    }
                } catch (e) {
                    const detail = e instanceof Error ? `${e.message}\n${e.stack || ''}` : String(e);
                    console.error('[ERROR] [Cron] Auto backup failed:', e);
                    await maybeSendBackupFailureAlert(detail);
                }
            };

            setInterval(doBackup, 24 * 60 * 60 * 1000);
            setTimeout(doBackup, 10_000);
        } else {
            console.log('[Cron] Auto backups are disabled. Set AUTO_BACKUP=true to enable.');
        }

        // --- ONE-TIME THUMBNAIL ASPECT-RATIO REPAIR + PERSISTENT IMPORT AUTO-RETRY WORKER ---
        const startImportQueueAndThumbnailRepair = async () => {
            try {
                const { repairLegacySquashedThumbnails } = await import('./lib/thumbnail-repair');
                const repairRes = await repairLegacySquashedThumbnails();
                if (repairRes.scanned > 0) {
                    console.log(
                        `[Startup] Thumbnail repair: scanned=${repairRes.scanned}, repaired=${repairRes.repaired}, skipped=${repairRes.skipped}`
                    );
                }
            } catch (e) {
                logDbStartupError('[Startup] Thumbnail repair failed:', e);
            }

            try {
                const { promoteLegacyFailedImportsOnStartup, runImportQueueTick } = await import(
                    './lib/import-processor'
                );
                await promoteLegacyFailedImportsOnStartup();
                await runImportQueueTick();
                setInterval(() => {
                    void runImportQueueTick();
                }, 60_000);
                console.log('[Cron] Import auto-retry queue worker active (polling every 60s).');
            } catch (e) {
                logDbStartupError('[Startup] Import queue worker failed to initialize:', e);
            }
        };

        setTimeout(() => {
            void startImportQueueAndThumbnailRepair();
        }, 15_000);

        const runMediaRecovery = async () => {
            if (process.env.MEDIA_RECOVERY === 'false') {
                console.log('[Cron] Media recovery is disabled (MEDIA_RECOVERY=false).');
                return;
            }
            try {
                const { runMissingMediaRecovery, maybeSendMissingMediaAlert } = await import('./lib/media-recovery');
                const r = await runMissingMediaRecovery();
                console.log(
                    `[Cron] Media recovery: restored ${r.recovered}, still missing ${r.stillMissing.length}`
                );
                await maybeSendMissingMediaAlert(r);
            } catch (e) {
                logDbStartupError('[Cron] Media recovery failed:', e);
            }
        };

        // --- ORPHANED MEDIA CLEANUP CRON ---
        const cleanOrphanedMedia = async () => {
            try {
                console.log('[Cron] Starting cleanup of orphaned media...');
                const { prisma } = await import('./lib/prisma');

                const recipes = await prisma.recipe.findMany({
                    select: {
                        videoPath: true,
                        thumbnailPath: true,
                        originalThumbnail: true,
                        suggestedThumbnails: true,
                        media: true,
                    },
                });

                const activeFiles = new Set<string>();

                const addFile = (p: string | null | undefined) => {
                    if (!p) return;
                    if (p.startsWith('http://') || p.startsWith('https://') || p.startsWith('data:')) return;
                    const filename = path.basename(p);
                    if (filename) activeFiles.add(filename);
                };

                for (const r of recipes) {
                    addFile(r.videoPath);
                    addFile(r.thumbnailPath);
                    addFile(r.originalThumbnail);

                    if (r.suggestedThumbnails) {
                        r.suggestedThumbnails.split(',').forEach((p: string) => addFile(p.trim()));
                    }
                    if (r.media) {
                        r.media.split(',').forEach((p: string) => addFile(p.trim()));
                    }
                }

                const isStillReferenced = (file: string, matchStem: boolean) => {
                    if (activeFiles.has(file)) return true;
                    if (matchStem) {
                        const stem = path.parse(file).name;
                        if (stem && activeFiles.has(stem)) return true;
                    }
                    return false;
                };

                const dirsToClean: { dir: string; matchStem: boolean }[] = [
                    { dir: path.join(process.cwd(), 'public', 'videos'), matchStem: true },
                    { dir: path.join(process.cwd(), 'public', 'thumbnails'), matchStem: false },
                ];

                let deletedCount = 0;
                const now = Date.now();
                const MAX_AGE_MS = 24 * 60 * 60 * 1000;

                for (const { dir, matchStem } of dirsToClean) {
                    try {
                        const files = await fs.readdir(/*turbopackIgnore: true*/ dir);
                        for (const file of files) {
                            if (file === '.placeholder' || file === '.gitkeep') continue;

                            if (!isStillReferenced(file, matchStem)) {
                                const filePath = path.join(/*turbopackIgnore: true*/ dir, file);
                                const stats = await fs.stat(/*turbopackIgnore: true*/ filePath);

                                if (now - stats.mtimeMs > MAX_AGE_MS) {
                                    await fs.unlink(filePath);
                                    deletedCount++;
                                    console.log(`[Cron] Deleted orphaned media: ${filePath}`);
                                }
                            }
                        }
                    } catch (err: unknown) {
                        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') {
                            console.error(`[Cron] Error reading media directory ${dir}:`, err);
                        }
                    }
                }

                console.log(`[Cron] Cleanup done. Deleted ${deletedCount} orphaned files.`);
            } catch (e) {
                logDbStartupError('[Cron] Clean orphaned media failed:', e);
            }
        };

        const mediaMaintenance = async () => {
            await runMediaRecovery();
            await cleanOrphanedMedia();
        };

        const maintenanceInitialMs = Math.max(
            10_000,
            parseInt(process.env.MEDIA_MAINTENANCE_INITIAL_DELAY_MS || '120000', 10) || 120_000
        );

        setInterval(mediaMaintenance, 24 * 60 * 60 * 1000);
        setTimeout(mediaMaintenance, maintenanceInitialMs);
        console.log(
            `[Cron] Media maintenance (recovery + orphan cleanup) first run in ${Math.round(maintenanceInitialMs / 1000)}s, then every 24h.`
        );

        const scheduleYtdlpUpdates = async () => {
            if (process.env.YT_DLP_AUTO_UPDATE_NIGHTLY === 'false') {
                console.log('[Cron] Nightly yt-dlp updates are disabled (YT_DLP_AUTO_UPDATE_NIGHTLY=false).');
                return;
            }
            const { msUntilNextLocalHour, updateYtdlp } = await import('./lib/ytdlp-update');
            const updateHour = Math.min(
                23,
                Math.max(0, parseInt(process.env.YT_DLP_UPDATE_HOUR || '3', 10) || 3)
            );

            const runNightlyUpdate = async () => {
                try {
                    const result = await updateYtdlp('nightly');
                    if (result.ok && !result.skipped && result.versionAfter && result.versionAfter !== result.versionBefore) {
                        const { requeueAuthBlockedJobs } = await import('./lib/import-processor');
                        await requeueAuthBlockedJobs('ytdlp-updated');
                    }
                } catch (e) {
                    console.error('[Cron] Nightly yt-dlp update failed:', e);
                }
            };

            const firstDelay = msUntilNextLocalHour(updateHour);
            setTimeout(() => {
                void runNightlyUpdate();
                setInterval(runNightlyUpdate, 24 * 60 * 60 * 1000);
            }, firstDelay);
            console.log(
                `[Cron] Nightly yt-dlp update scheduled at ${String(updateHour).padStart(2, '0')}:00 local (first in ${Math.round(firstDelay / 1000)}s), then every 24h.`
            );
        };

        if (process.env.YT_DLP_AUTO_UPDATE_ON_STARTUP === 'true') {
            setTimeout(async () => {
                try {
                    const { updateYtdlp } = await import('./lib/ytdlp-update');
                    await updateYtdlp('startup');
                } catch (e) {
                    console.error('[Cron] Startup yt-dlp update failed:', e);
                }
            }, 15_000);
        }

        void scheduleYtdlpUpdates();
    }
}
