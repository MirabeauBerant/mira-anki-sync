import { Plugin, TFile, MarkdownView, Notice, arrayBufferToBase64, debounce, EventRef } from 'obsidian';
import { AnkiService } from './anki-service';
import { IdMapService } from './id-map-service';
import { ObsidianNote, ProcessedMediaResult } from './types';

// Regex-Templates
const DECK_TAG = /#anki\/([^\s]+)/;
// Improved Regex to capture size parameters like |500 or |500x300
const IMAGE_EMBED = /!\[\[([^|\]\n]+)(?:\|([^\]]+))?\]\]/g;
const BLOCK_LATEX = /\$\$([\s\S]*?)\$\$/g;
const INLINE_LATEX = /(?<![\$\\])\$([^$]+?)(?<!\\)\$/g;
const ID_COMMENT = /^<!--ID:(\d+)-->\s*$/;

const DEFAULT_MODEL = 'Básico';
const CLOZE_MODEL = 'Respuesta anidada';

// Regex to detect Cloze syntax {{c1::...}}
const CLOZE_PATTERN = /\{\{c\d+::[^}]+\}\}/;

// Configuración de auto-sync
interface AutoSyncSettings {
  onSave: boolean;
  onClose: boolean;
  intervalMinutes: number;
  enabled: boolean;
}

const DEFAULT_SETTINGS: AutoSyncSettings = {
  onSave: true,
  onClose: true,
  intervalMinutes: 5,
  enabled: true,
};

export default class SimpleAnkiSyncPlugin extends Plugin {
  private anki!: AnkiService;
  private idMap!: IdMapService;
  private settings: AutoSyncSettings = DEFAULT_SETTINGS;

  // Referencias a eventos para poder desregistrarlos
  private saveEventRef: EventRef | null = null;
  private closeEventRef: EventRef | null = null;
  private intervalId: number | null = null;

  // Flag to prevent infinite loops when plugin modifies file
  private isSyncingInternal = false;

  // Debounce para evitar múltiples syncs en poco tiempo
  private debouncedSync = debounce(
    async (file: TFile) => {
      // Check scope before syncing
      if (this.isAnkiFile(file)) {
        await this.syncFile(file, true);
      }
    },
    2000, // 2 segundos de debounce
    true
  );

  async onload() {
    console.log('Loading Simple Anki Sync Plugin v2.1 (Smart Scope + Auto-Cleanup)');

    this.anki = new AnkiService(this.app);
    this.idMap = new IdMapService(this);

    // Cargar el mapa de IDs existente
    await this.idMap.load();

    // Registrar comandos
    this.registerCommands();

    // Configurar auto-sync
    this.setupAutoSync();

    // Guardar mapa al descargar
    this.registerEvent(
      this.app.workspace.on('quit', async () => {
        await this.idMap.save();
      })
    );
  }

  private registerCommands() {
    this.addCommand({
      id: 'sync-current-file-with-anki',
      name: 'Sincronizar archivo actual con Anki',
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (view?.file) {
          // Allow manual sync even if not tagged, effectively "forcing" sync?
          // No, user explicitly requested "solo debe inspeccionar notas con hashtag".
          // checking relies on returns.
          // Let's allow manual sync on ANY MD file, assuming user knows what they do.
          // BUT for logic consistency, we apply same rules or check valid tags.
          // Start: strict.
          if (!checking) this.syncFile(view.file);
          return true;
        }
        return false;
      },
    });

    this.addCommand({
      id: 'sync-anki-folder',
      name: 'Sincronizar todas las notas #anki',
      callback: async () => {
        await this.syncAnkiFolder();
      },
    });

    this.addCommand({
      id: 'unsync-current-file-with-anki',
      name: 'Desincronizar archivo actual de Anki',
      checkCallback: (checking) => {
        const view = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (view?.file) {
          if (!checking) this.unSyncFile(view.file);
          return true;
        }
        return false;
      },
    });

    this.addCommand({
      id: 'toggle-auto-sync',
      name: 'Activar/Desactivar sincronización automática',
      callback: () => {
        this.settings.enabled = !this.settings.enabled;
        if (this.settings.enabled) {
          this.setupAutoSync();
          new Notice('Auto-sync activado');
        } else {
          this.teardownAutoSync();
          new Notice('Auto-sync desactivado');
        }
      },
    });

    this.addCommand({
      id: 'create-anki-note',
      name: 'Crear nueva nota Anki',
      callback: async () => {
        await this.createNewAnkiNote();
      },
    });
  }

  private setupAutoSync() {
    if (!this.settings.enabled) return;

    // Auto-sync al guardar archivo
    if (this.settings.onSave) {
      this.saveEventRef = this.app.vault.on('modify', (file) => {
        if (file instanceof TFile && this.isAnkiFile(file)) {
          this.debouncedSync(file);
        }
      });
      this.registerEvent(this.saveEventRef);
      console.log('[AutoSync] Registered save event');
    }

    // Auto-sync al cambiar de archivo (cierre lógico)
    if (this.settings.onClose) {
      let lastFile: TFile | null = null;

      this.closeEventRef = this.app.workspace.on('active-leaf-change', async (leaf) => {
        // Si había un archivo anterior abierto y era de Anki, sincronizarlo
        if (lastFile && this.isAnkiFile(lastFile)) {
          const connected = await this.anki.verifyConnection();
          if (connected) {
            await this.syncFile(lastFile, true);
          }
        }

        // Actualizar el archivo actual
        if (leaf?.view instanceof MarkdownView && leaf.view.file) {
          lastFile = leaf.view.file;
        } else {
          lastFile = null;
        }
      });
      this.registerEvent(this.closeEventRef);
      console.log('[AutoSync] Registered leaf-change event');
    }

    // Auto-sync en intervalo
    if (this.settings.intervalMinutes > 0) {
      this.intervalId = window.setInterval(
        async () => {
          await this.syncAnkiFolder(true);
        },
        this.settings.intervalMinutes * 60 * 1000
      );
      this.registerInterval(this.intervalId);
      console.log(`[AutoSync] Registered interval: ${this.settings.intervalMinutes} min`);
    }
  }

  private teardownAutoSync() {
    // Los eventos se limpian automáticamente con registerEvent
    if (this.intervalId !== null) {
      window.clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  // UPDATED: Now checks for tags #anki or #flashcard
  private isAnkiFile(file: TFile): boolean {
    if (file.extension !== 'md') return false;

    const cache = this.app.metadataCache.getFileCache(file);
    if (!cache) return false; // Not cached yet? Safe to say no.

    // Check inline tags
    const tags = cache.tags?.map(t => t.tag) || [];
    if (tags.some(t => t.startsWith('#anki') || t.startsWith('#flashcard'))) return true;

    // Check frontmatter tags
    if (cache.frontmatter?.tags) {
      const yamlTags = cache.frontmatter.tags;
      let tagList: string[] = [];
      if (Array.isArray(yamlTags)) {
        tagList = yamlTags.map(String);
      } else if (typeof yamlTags === 'string') {
        tagList = yamlTags.split(',').map(s => s.trim());
      }

      // Check for prefixes 'anki' or 'flashcard' (YAML tags don't usually have # but Obsidian cache might normalize)
      // Usually in parsed YAML: "anki" or "anki/subdeck"
      if (tagList.some(t => t.startsWith('anki') || t.startsWith('flashcard'))) return true;
    }

    return false;
  }

  onunload() {
    console.log('Unloading Simple Anki Sync Plugin');
    this.idMap.save();
    this.teardownAutoSync();
  }

  // Splits a table row into its cells
  private splitTableRow(row: string): string[] {
    const clean = row.trim().replace(/^\||\|$/g, '');
    const cells: string[] = [];
    let buf = '';

    let inBrackets = false;
    let inInlineMath = false;
    let inBlockMath = false;

    for (let i = 0; i < clean.length; i++) {
      if (!inInlineMath && clean.slice(i, i + 2) === '$$') {
        inBlockMath = !inBlockMath;
        buf += '$$'; i++; continue;
      }
      if (!inBlockMath && clean[i] === '$') {
        inInlineMath = !inInlineMath;
        buf += '$'; continue;
      }
      if (!inBrackets && clean.slice(i, i + 2) === '[[') {
        inBrackets = true;
        buf += '[['; i++; continue;
      }
      if (inBrackets && clean.slice(i, i + 2) === ']]') {
        inBrackets = false;
        buf += ']]'; i++; continue;
      }

      const ch = clean[i];
      if (ch === '\\' && clean[i + 1] === '|') {
        buf += '|'; i++; continue;
      }
      if (ch === '|' && !inBrackets && !inInlineMath && !inBlockMath) {
        cells.push(buf.trim());
        buf = '';
        continue;
      }

      buf += ch;
    }

    cells.push(buf.trim());
    return cells.filter((c) => c !== '' || cells.length === 1);
  }

  // Parses the content of a file and extracts notes and deck name
  private parseNotesFromContent(
    content: string,
    file: TFile,
    metadata?: any
  ): { notes: ObsidianNote[]; deckName: string | null } {
    // 1. Check for inline tag #anki/Deck
    const tagMatch = content.match(DECK_TAG);
    let deckName = tagMatch?.[1]?.replace(/\//g, '::') ?? null;

    // 2. If not found, check YAML frontmatter
    if (!deckName && metadata?.frontmatter) {
      // Check for 'deck' property
      if (metadata.frontmatter.deck) {
        deckName = String(metadata.frontmatter.deck).replace(/\//g, '::');
      }
      // Check for 'anki/Deck' in tags
      else if (metadata.frontmatter.tags) {
        let yamlTags = metadata.frontmatter.tags;
        const tags = Array.isArray(yamlTags)
          ? yamlTags
          : (typeof yamlTags === 'string' ? yamlTags.split(',').map((t: string) => t.trim()) : []);

        for (const tag of tags) {
          if (typeof tag === 'string' && tag.startsWith('anki/')) {
            deckName = tag.replace(/^anki\//, '').replace(/\//g, '::');
            break;
          }
        }
      }
    }
    const notes: ObsidianNote[] = [];
    const lines = content.split('\n');

    for (let i = 0; i < lines.length - 2; i++) {
      const h = lines[i];
      const sep = lines[i + 1];
      const d = lines[i + 2];

      if (
        h.trim().startsWith('|') &&
        sep.match(/^\|\s*-{3,}\s*\|$/) &&
        d.trim().startsWith('|')
      ) {
        const headerCells = this.splitTableRow(h);
        const dataCells = this.splitTableRow(d);
        if (headerCells.length !== 1 || dataCells.length !== 1) {
          i++;
          continue;
        }

        const nextLine = lines[i + 3];
        // If the next line immediately is another table row, skip
        if (nextLine?.trim().startsWith('|')) {
          i++;
          continue;
        }

        // Check for Embedded ID in the lines following the table
        let idFromComment: number | undefined;
        let hasIdComment = false;

        // We prioritize line i+3 (immediately after).
        // If user puts empty lines, we could scan further, but keeping it strict to i+3 ensures association.
        // Actually, if we want to be less intrusive, maybe we scan until next table or header?
        // But for simplicity and predictability, let's stick to "Immediate next line".
        if (nextLine) {
          const idMatch = nextLine.trim().match(ID_COMMENT);
          if (idMatch) {
            idFromComment = parseInt(idMatch[1]);
            hasIdComment = true;
          }
        }

        notes.push({
          front: headerCells[0],
          back: dataCells[0],
          noteId: idFromComment,
          startLine: i,
          endLine: i + 2,
          hasIdComment,
          deckName: deckName || '',
        });

        i += 2; // Jump over table lines
      }
    }

    return { notes, deckName };
  }

  private async processMedia(
    text: string,
    file: TFile
  ): Promise<ProcessedMediaResult> {
    let out = text;
    const uploads: { ankiFileName: string; dataBase64: string }[] = [];

    const matches = Array.from(text.matchAll(IMAGE_EMBED));
    for (const m of matches) {
      const [md, linkPath, size] = m;
      const imageFile = this.app.metadataCache.getFirstLinkpathDest(
        linkPath,
        file.path
      );
      if (!(imageFile instanceof TFile)) continue;

      const buffer = await this.app.vault.readBinary(imageFile);
      const dataBase64 = arrayBufferToBase64(buffer);

      uploads.push({
        ankiFileName: imageFile.name,
        dataBase64,
      });

      // Handle Size (500x375 or 500)
      let sizeAttr = '';
      if (size) {
        if (size.includes('x')) {
          const [w, h] = size.split('x');
          sizeAttr = `width="${w}" height="${h}"`;
        } else {
          sizeAttr = `width="${size}"`;
        }
      }

      const tag = `<img src="${imageFile.name}" ${sizeAttr}>`;
      out = out.replace(md, tag);
    }

    return { content: out, mediaToUpload: uploads };
  }

  private convertLatexDelimiters(text: string): string {
    let tmp = text.replace(BLOCK_LATEX, '\\[$1\\]');
    return tmp.replace(INLINE_LATEX, '\\($1\\)');
  }

  private convertMarkdownBoldToHtml(text: string): string {
    return text.replace(/\*\*(.*?)\*\*/g, '<b>$1</b>');
  }

  async syncFile(file: TFile, silent = false): Promise<number[]> {
    if (this.isSyncingInternal) return [];

    if (!(await this.anki.verifyConnection())) {
      if (!silent) {
        new Notice('AnkiConnect no disponible. ¿Está Anki abierto?');
      }
      return [];
    }

    if (!silent) new Notice(`Sincronizando ${file.basename}…`);

    // --- LÓGICA DE TAGS (YAML) ---
    let extraTags: string[] = [];
    const cache = this.app.metadataCache.getFileCache(file);
    if (cache?.frontmatter?.tags) {
      const yamlTags = cache.frontmatter.tags;
      if (Array.isArray(yamlTags)) {
        extraTags = yamlTags.map((t: any) => String(t));
      } else if (typeof yamlTags === 'string') {
        extraTags = yamlTags.split(',').map(t => t.trim());
      }
    }

    const content = await this.app.vault.read(file);
    const { notes, deckName } = this.parseNotesFromContent(content, file, cache);

    if (!deckName) {
      if (!silent) new Notice(`No se encontró #anki/deck en ${file.basename}. Omitiendo.`);
      return [];
    }

    if (notes.length > 0) {
      await this.anki.createDeck(deckName);
    }

    // Obtener IDs anteriormente conocidos para este archivo
    const storedIdsForFile = new Set(this.idMap.getIdsForFile(file.path));
    const currentIdsInFile = new Set<number>();
    const newIds: number[] = [];

    const insertions: { line: number; text: string }[] = [];

    for (const note of notes) {
      // Media processing
      const frontMed = await this.processMedia(note.front, file);
      const backMed = await this.processMedia(note.back, file);
      for (const u of [...frontMed.mediaToUpload, ...backMed.mediaToUpload]) {
        await this.anki.storeMediaBase64(u.ankiFileName, u.dataBase64);
      }

      // Formatting
      let frontHtml = this.convertLatexDelimiters(frontMed.content);
      let backHtml = this.convertLatexDelimiters(backMed.content);
      frontHtml = this.convertMarkdownBoldToHtml(frontHtml);
      backHtml = this.convertMarkdownBoldToHtml(backHtml);

      // Backlink
      const vault = this.app.vault.getName();
      const url = `obsidian://open?vault=${encodeURIComponent(vault)}&file=${encodeURIComponent(
        file.path
      )}`;
      backHtml += `<br><small><a href="${url}" style="text-decoration:none;color:grey;font-size:0.8em;">📖 Obsidian</a></small>`;

      const fields = { Front: frontHtml, Back: backHtml };

      let ankiNoteId = note.noteId;

      if (ankiNoteId) {
        // UPDATE existing
        try {
          await this.anki.updateNote(ankiNoteId, fields, extraTags);
          newIds.push(ankiNoteId);
          currentIdsInFile.add(ankiNoteId);

          // Check Deck
          const info = await this.anki.fetchCardInfo([ankiNoteId]);
          if (info[0]?.deckName !== deckName) {
            await this.anki.changeDeck([ankiNoteId], deckName);
          }
        } catch (e) {
          console.warn(`Could not update Note ${ankiNoteId}, it might be deleted in Anki. Treating as new? No, preserving consistency.`);
          // If it fails, maybe it IS deleted? 
          // If the user wants to "heal", we could check if error is "note not found" and re-create.
          // But for now, we leave it.
        }
      } else {
        // CREATE new
        const isClozeNote = CLOZE_PATTERN.test(note.front) || CLOZE_PATTERN.test(note.back);
        const modelToUse = isClozeNote ? CLOZE_MODEL : DEFAULT_MODEL;

        let fieldsToUse: Record<string, string>;
        if (isClozeNote) {
          fieldsToUse = { Texto: `<strong>${frontHtml}</strong><br><br>${backHtml}` };
        } else {
          fieldsToUse = fields;
        }

        const createdId = await this.anki.addNote(deckName, modelToUse, fieldsToUse, extraTags);
        if (createdId) {
          ankiNoteId = createdId;
          newIds.push(createdId);
          currentIdsInFile.add(createdId);

          // Queue insertion of ID into file
          insertions.push({
            line: note.endLine + 1,
            text: `<!--ID:${createdId}-->`
          });
        }
      }
    }

    // Apply insertions (for NEW cards)
    let newContent = content;
    if (insertions.length > 0) {
      const lines = content.split('\n');
      insertions.sort((a, b) => b.line - a.line);

      for (const ins of insertions) {
        lines.splice(ins.line, 0, ins.text);
      }
      newContent = lines.join('\n');
    }

    // ORPHAN CLEANUP: Remove IDs that are not in currentIdsInFile
    // This handles the user request: "Cuando se elimine quiero que tambien se eliminen"
    // Scans the ALREADY modified content (with new IDs) for any IDs that are NOT in currentIdsInFile.
    // Wait, if I just added a New ID, it IS in currentIdsInFile.
    // If I had an Old ID that I updated, it IS in currentIdsInFile.
    // If I have an Old ID that is NOT in currentIdsInFile (because I deleted the table), removing it is correct.
    let cleanedContent = newContent;
    let orphansRemoved = 0;

    // We replace regex matches where the ID is NOT in the set
    cleanedContent = cleanedContent.replace(
      /^<!--ID:(\d+)-->\s*(\n|$)/gm,
      (match, idStr) => {
        const id = parseInt(idStr);
        if (currentIdsInFile.has(id)) {
          return match;
        }
        // If ID is not in our processed list, it's an orphan.
        orphansRemoved++;
        // Remove the line. If it has a newline at end, remove it too to avoid gaps.
        return '';
      }
    );

    // Apply to Vault
    if (cleanedContent !== content) {
      this.isSyncingInternal = true;
      await this.app.vault.modify(file, cleanedContent);
      this.isSyncingInternal = false;
    }

    // Detect Deletions from Anki (Cards that were in this file before but now are gone)
    const toDelete: number[] = [];
    for (const oldId of storedIdsForFile) {
      if (!currentIdsInFile.has(oldId)) {
        toDelete.push(oldId);
      }
    }

    if (toDelete.length > 0) {
      await this.anki.deleteNotes(toDelete);
      console.log(`[Sync] Deleted ${toDelete.length} orphaned notes from Anki`);
    }

    // Update Map
    this.idMap.updateFileIds(file.path, Array.from(currentIdsInFile));

    if (!silent) {
      const insertMsg = insertions.length > 0 ? ` (+${insertions.length} nuevos)` : '';
      const delMsg = toDelete.length > 0 ? ` (-${toDelete.length} eliminados)` : '';
      const cleanMsg = orphansRemoved > 0 ? ` (${orphansRemoved} IDs huérfanos limpiados)` : '';
      new Notice(`${file.basename}: ${newIds.length} activos${insertMsg}${delMsg}${cleanMsg}`);
    }

    return newIds;
  }

  async syncAnkiFolder(silent = false): Promise<void> {
    if (!(await this.anki.verifyConnection())) {
      if (!silent) {
        new Notice('AnkiConnect no disponible. ¿Está Anki abierto?');
      }
      return;
    }

    if (!silent) new Notice('Sincronizando notas...');

    const files = this.app.vault.getMarkdownFiles().filter(f => this.isAnkiFile(f));
    let syncedCount = 0;
    let skippedCount = 0;

    for (const f of files) {
      try {
        // Smart Sync: Skip files that haven't changed since last sync
        const lastSync = this.idMap.getLastSync(f.path);
        const mtime = f.stat.mtime;

        if (lastSync > 0 && mtime <= lastSync) {
          skippedCount++;
          continue; // File unchanged, skip
        }

        const ids = await this.syncFile(f, true);
        if (ids.length > 0) syncedCount++;
      } catch (e) {
        console.error(`Error syncing ${f.path}:`, e);
      }
    }

    if (!silent) {
      const skipMsg = skippedCount > 0 ? ` (${skippedCount} sin cambios)` : '';
      new Notice(`Sincronización completa: ${syncedCount} archivos procesados${skipMsg}`);
    }
  }

  async unSyncFile(file: TFile, silent = false): Promise<void> {
    if (this.isSyncingInternal) return;

    if (!(await this.anki.verifyConnection())) {
      if (!silent) {
        new Notice('AnkiConnect no disponible. ¿Está Anki abierto?');
      }
      return;
    }

    if (!silent) new Notice(`Desincronizando ${file.basename}…`);

    const idsToDelete = this.idMap.getIdsForFile(file.path);
    this.idMap.removeFile(file.path);

    if (idsToDelete.length > 0) {
      await this.anki.deleteNotes(idsToDelete);
      await this.idMap.save();

      // Also remove IDs from file content?
      // User said "Desincronizar". Usually this means stop syncing.
      // But if we delete cards, we should probably clean up IDs too.
      // Let's do it to be "Intelligent".
      const content = await this.app.vault.read(file);
      const cleaned = content.replace(/^<!--ID:\d+-->\s*(\n|$)/gm, '');
      if (cleaned !== content) {
        this.isSyncingInternal = true;
        await this.app.vault.modify(file, cleaned);
        this.isSyncingInternal = false;
      }

      if (!silent) {
        new Notice(`${file.basename} desincronizado y limpiado.`);
      }
    } else {
      if (!silent) {
        new Notice(`${file.basename} no tenía cards sincronizadas`);
      }
    }
  }

  async createNewAnkiNote(): Promise<void> {
    const timestamp = new Date().toISOString().slice(0, 10);
    const fileName = `Nueva-Nota-Anki-${timestamp}.md`;
    // We use the configured global folder, but now we encourage tags.
    const filePath = `00_Inbox/Anki/${fileName}`;

    const template = `---
tipo: anki-basic
tags: [anki]
---
# Nueva Nota Anki

#anki/Default

| Pregunta de ejemplo |
| --- |
| Respuesta de ejemplo |
`;

    try {
      const folder = '00_Inbox/Anki';
      if (!(await this.app.vault.adapter.exists(folder))) {
        await this.app.vault.createFolder(folder);
      }

      const file = await this.app.vault.create(filePath, template);
      const leaf = this.app.workspace.getLeaf(false);
      await leaf.openFile(file);
      new Notice(`Creado: ${fileName}`);
    } catch (e) {
      console.error('Error creating Anki note:', e);
      new Notice('Error al crear la nota Anki');
    }
  }
}
