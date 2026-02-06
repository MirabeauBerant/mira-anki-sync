export interface AnkiNote {
  noteId?: number;
  front: string;
  back: string;
  deckName: string;
}

export interface ObsidianNote {
  noteId?: number; // ID read from <!--ID:123-->
  front: string;
  back: string;
  deckName: string; // Parsed from context
  startLine: number;
  endLine: number;
  isCloze?: boolean;
  hasIdComment?: boolean; // True if <!--ID:123--> was found
}

export interface ProcessedMediaResult {
  content: string;
  mediaToUpload: {
    ankiFileName: string;
    dataBase64: string;
  }[];
}
