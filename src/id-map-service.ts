import { Plugin } from 'obsidian';

const MAP_FILE = 'anki-id-map.json';

// Stores the list of Anki IDs known to exist in a file at the last sync.
export interface FileMapEntry {
  ids: number[];
  lastSync: number;
}

export type IdMap = Record<string, FileMapEntry>;

export class IdMapService {
  private map: IdMap = {};
  private plugin: Plugin;
  private mapPath: string;
  private dirty = false;

  constructor(plugin: Plugin) {
    this.plugin = plugin;
    this.mapPath = `${plugin.manifest.dir}/${MAP_FILE}`;
  }

  async load(): Promise<void> {
    try {
      const adapter = this.plugin.app.vault.adapter;
      if (await adapter.exists(this.mapPath)) {
        const content = await adapter.read(this.mapPath);
        this.map = JSON.parse(content);
        console.log(`[IdMapService] Loaded map for ${Object.keys(this.map).length} files`);
      } else {
        this.map = {};
        console.log('[IdMapService] No existing map found, starting fresh');
      }
    } catch (err) {
      console.error('[IdMapService] Failed to load map:', err);
      this.map = {};
    }
  }

  async save(): Promise<void> {
    if (!this.dirty) return;
    try {
      const adapter = this.plugin.app.vault.adapter;
      await adapter.write(this.mapPath, JSON.stringify(this.map, null, 2));
      this.dirty = false;
      console.log('[IdMapService] Map saved');
    } catch (err) {
      console.error('[IdMapService] Failed to save map:', err);
    }
  }

  // Updates the list of known Anki IDs for a specific file
  updateFileIds(filePath: string, ids: number[]): void {
    this.map[filePath] = {
      ids,
      lastSync: Date.now(),
    };
    this.dirty = true;
  }

  // Returns the list of Anki IDs that were previously synced for this file
  getIdsForFile(filePath: string): number[] {
    return this.map[filePath]?.ids || [];
  }

  // Returns the timestamp of the last successful sync for a file
  getLastSync(filePath: string): number {
    return this.map[filePath]?.lastSync || 0;
  }

  // Check if an ID maps to a different file (optional check for duplicates/moves)
  findFileForId(ankiId: number): string | undefined {
    for (const [path, entry] of Object.entries(this.map)) {
      if (entry.ids.includes(ankiId)) return path;
    }
    return undefined;
  }

  // Delete entry for a file (e.g. if file is deleted)
  removeFile(filePath: string): void {
    if (this.map[filePath]) {
      delete this.map[filePath];
      this.dirty = true;
    }
  }
}
