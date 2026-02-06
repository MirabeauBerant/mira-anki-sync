# Mira Anki Sync - Obsidian Plugin

> **Fork personalizado de [Simple Anki Sync](https://github.com/lukmay/simple-anki-sync) por MirabeauBerant**

> **⚠️ Prerequisite**: Anki must be running with the AnkiConnect extension installed and active.
> 
> - Install from [AnkiWeb](https://ankiweb.net/shared/info/2055492159)
> - More details: [AnkiConnect homepage](https://git.sr.ht/~foosoft/anki-connect)

---

## 🔱 About This Fork

This is a personalized fork of Simple Anki Sync with custom modifications for my personal workflow. This version is **not intended to receive updates from the original repository**.

### Changes from Original
- Custom modifications for personal workflow optimization
- Independent versioning starting at v2.0.0

---

## Features

### Main Feature: Obsidian → Anki Sync

Commands:    
- `Sync current file With Anki`   
- `Sync entire vault With Anki`    
- `Unsync current file with Anki`

Sync any minimal Markdown table from Obsidian into Anki as Basic cards. Just tag your note with the deck name and subdeck:

`#anki/MyDeck/Subdeck`

Then write your cards in this format:

```markdown
| Front |
| ----- |
| Back  |
```

You can even include line breaks and images in-editor:

```markdown
| Front with math: $x = \frac{-b \pm \sqrt{b^2 - 4ac}}{2a}$      |
| -------------------------------------------------------------- |
| Back<br><br>With newlines, and images<br>![[example_tree.png]] |
```

---

## Quality-of-Life Features

- **Deck renaming**: Rename your `#anki/…` tag and on next sync all existing cards move into the new deck automatically.
- **Image support & resizing**: Embed images on either side using `![[image.png]]` and control their display size inline eg. `![[image.png|300]]`.
- **Math auto-formatting**: Dollar-delimited LaTeX in Obsidian becomes nicely rendered in Anki.
- **Automatic deletion**: Delete a card in Obsidian and the corresponding Anki card is removed on sync.
- **Backlinks**: Each card carries a URL back to its source note for easy context retrieval.
- **Anki-Tags**: Each card in Anki has a assigned tag `obsidian_simple_anki_sync_created`.

---

## Installation

### Manual Installation
1. Clone this repository into your vault's plugin folder:
   ```bash
   cd <YourVault>/.obsidian/plugins/
   git clone https://github.com/MirabeauBerant/mira-anki-sync.git
   ```
2. Install dependencies and build:
   ```bash
   cd mira-anki-sync
   npm install
   npm run build
   ```
3. Enable in Obsidian Settings > Community plugins

---

## Credits

Original plugin by [Lukas Mayr](https://github.com/lukmay/simple-anki-sync).

---

*Happy studying!* 📚
