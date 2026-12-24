// What the TypeScript compiler knows about code: errors with fixes, hover text, suggestions, definitions, renames. Used by
// the local service (lsp.ts, real files) and by the browser (lib/code/ts-worker.ts, files in memory), so this file must
// not use anything from Node.
export type LspDiagnostic = { line: number; col: number; endLine: number; endCol: number; message: string; severity: "error" | "warning"; fixes?: LspFix[] };
/** A change to one file. Positions count characters in the file's text as the service saw it. */
export type LspEdit = { path: string; start: number; length: number; newText: string };
export type LspFix = { title: string; edits: LspEdit[] };
export type LspHover = { line: number; col: number; endLine: number; endCol: number; text: string; docs: string };
/** The call around the cursor: the function's parameters and which one is being typed. */
export type LspSignature = { prefix: string; params: { label: string; docs: string }[]; suffix: string; active: number; docs: string; others: number };
/** `edits`: what choosing it changes elsewhere in the file, such as an import. */
export type LspCompletions = { options: { label: string; kind: string; near: boolean; edits?: LspEdit[] }[] };
export type LspLocation = { path: string; line: number; col: number; text?: string };
export type LspRenameEdit = LspEdit;
export type LspTarget = "definition" | "type" | "implementation";
export type LspSymbol = { name: string; kind: string; inside: string; path: string; line: number; col: number };

export type TsModule = typeof import("typescript");
const MAX_FIXES = 12; // problems per check that come with ready-made fixes
const MAX_OPTIONS = 400;

/** One file in one project. `relOf` turns the compiler's file name into a path in the project, or null when it is outside. */
export class TsFile {
  private ts: TsModule;
  private service: import("typescript").LanguageService;
  private file: string;
  private relOf: (fileName: string) => string | null;
  constructor(ts: TsModule, service: import("typescript").LanguageService, file: string, relOf: (fileName: string) => string | null) {
    this.ts = ts;
    this.service = service;
    this.file = file;
    this.relOf = relOf;
  }
  private source() {
    return this.service.getProgram()?.getSourceFile(this.file);
  }

  private toPos(sf: import("typescript").SourceFile, line: number, col: number): number {
    return sf.getPositionOfLineAndCharacter(Math.max(0, line - 1), Math.max(0, col - 1));
  }

  private fromPos(sf: import("typescript").SourceFile, pos: number): { line: number; col: number } {
    const lc = sf.getLineAndCharacterOfPosition(pos);
    return { line: lc.line + 1, col: lc.character + 1 };
  }

  diagnostics(): LspDiagnostic[] {
    const { ts, service, file } = this;
    const sf = this.source();
    if (!sf) return [];
    const all = [...service.getSyntacticDiagnostics(file), ...service.getSemanticDiagnostics(file)].slice(0, 80);
    return all.map((d, i) => {
      const start = d.start ?? 0;
      const end = start + Math.max(1, d.length ?? 1);
      const a = this.fromPos(sf, start);
      const b = this.fromPos(sf, Math.min(end, sf.text.length));
      return {
        line: a.line,
        col: a.col,
        endLine: b.line,
        endCol: b.col,
        message: ts.flattenDiagnosticMessageText(d.messageText, "\n"),
        severity: d.category === ts.DiagnosticCategory.Warning ? "warning" as const : "error" as const,
        ...(i < MAX_FIXES ? { fixes: this.fixes(start, end, d.code) } : {}),
      };
    });
  }

  private edits(changes: readonly import("typescript").FileTextChanges[]): LspEdit[] {
    return changes.flatMap((c) => {
      const rel = this.relOf(c.fileName);
      return rel && !c.isNewFile ? c.textChanges.map((t) => ({ path: rel, start: t.span.start, length: t.span.length, newText: t.newText })) : [];
    });
  }

  private fixes(start: number, end: number, code: number): LspFix[] {
    try {
      return this.service.getCodeFixesAtPosition(this.file, start, end, [code], { indentSize: 2, convertTabsToSpaces: true }, {})
        .slice(0, 4)
        .map((f) => ({ title: f.description, edits: this.edits(f.changes) }))
        .filter((f) => f.edits.length);
    } catch {
      return []; // the compiler can fail on half-written code; the problem itself is still shown
    }
  }

  hover(line: number, col: number): LspHover | null {
    const sf = this.source();
    const info = sf && this.service.getQuickInfoAtPosition(this.file, this.toPos(sf, line, col));
    if (!sf || !info) return null;
    const a = this.fromPos(sf, info.textSpan.start);
    const b = this.fromPos(sf, info.textSpan.start + info.textSpan.length);
    return { line: a.line, col: a.col, endLine: b.line, endCol: b.col, text: this.ts.displayPartsToString(info.displayParts).slice(0, 2000), docs: this.ts.displayPartsToString(info.documentation).slice(0, 2000) };
  }

  complete(line: number, col: number): LspCompletions {
    const sf = this.source();
    if (!sf) return { options: [] };
    const pos = this.toPos(sf, line, col);
    const typed = /[\w$]*$/.exec(sf.text.slice(Math.max(0, pos - 100), pos))![0].toLowerCase();
    const found = this.service.getCompletionsAtPosition(this.file, pos, {});
    // sortText 11: things declared nearby; higher numbers are globals and keywords.
    return { options: (found?.entries ?? []).filter((e) => e.name.toLowerCase().includes(typed)).slice(0, MAX_OPTIONS).map((e) => ({ label: e.name, kind: e.kind, near: e.sortText <= "11" })) };
  }

  signature(line: number, col: number): LspSignature | null {
    const sf = this.source();
    const help = sf && this.service.getSignatureHelpItems(this.file, this.toPos(sf, line, col), {});
    const item = help?.items[help.selectedItemIndex];
    if (!help || !item) return null;
    const text = (parts: import("typescript").SymbolDisplayPart[]) => this.ts.displayPartsToString(parts).slice(0, 1000);
    const active = item.isVariadic ? Math.min(help.argumentIndex, item.parameters.length - 1) : help.argumentIndex;
    return { prefix: text(item.prefixDisplayParts), params: item.parameters.map((p) => ({ label: text(p.displayParts), docs: text(p.documentation) })), suffix: text(item.suffixDisplayParts), active, docs: text(item.documentation), others: help.items.length - 1 };
  }

  /** Sorts the imports and removes the unused ones. */
  organizeImports(): LspEdit[] {
    return this.edits(this.service.organizeImports({ type: "file", fileName: this.file }, {}, {}));
  }

  /** Where a name is defined, where its type is, or what implements it. */
  definition(line: number, col: number, kind: LspTarget = "definition"): LspLocation[] {
    const sf = this.source();
    if (!sf) return [];
    const { service } = this;
    const pos = this.toPos(sf, line, col);
    return this.places((kind === "type" ? service.getTypeDefinitionAtPosition(this.file, pos) : kind === "implementation" ? service.getImplementationAtPosition(this.file, pos) : service.getDefinitionAtPosition(this.file, pos)) ?? []);
  }

  private places(found: readonly { fileName: string; textSpan: { start: number } }[]): LspLocation[] {
    return found.slice(0, 100).flatMap((d) => {
      const rel = this.relOf(d.fileName);
      const sf = this.service.getProgram()?.getSourceFile(d.fileName);
      if (!rel || !sf) return []; // outside the folder, such as a type from a library
      const at = this.fromPos(sf, d.textSpan.start);
      return [{ path: rel, line: at.line, col: at.col, text: (sf.text.split("\n")[at.line - 1] ?? "").trim().slice(0, 140) }];
    });
  }

  /** Functions, classes, variables and so on in the whole project whose name matches. */
  symbols(query: string): LspSymbol[] {
    if (!query) return [];
    const items = this.service.getNavigateToItems(query, 200, undefined, true, true);
    return items.flatMap((i) => this.places([i]).map((p) => ({ name: i.name, kind: i.kind, inside: i.containerName ?? "", path: p.path, line: p.line, col: p.col }))).slice(0, 100);
  }

  references(line: number, col: number): LspLocation[] {
    const sf = this.source();
    return sf ? this.places(this.service.getReferencesAtPosition(this.file, this.toPos(sf, line, col)) ?? []) : [];
  }

  rename(line: number, col: number, newName: string): LspEdit[] {
    const sf = this.source();
    if (!sf) return [];
    const pos = this.toPos(sf, line, col);
    const info = this.service.getRenameInfo(this.file, pos);
    if (!info.canRename) throw new Error(info.localizedErrorMessage || "Cannot rename this symbol.");
    return (this.service.findRenameLocations(this.file, pos, false, false) ?? []).flatMap((loc) => {
      const path = this.relOf(loc.fileName);
      return path ? [{ path, start: loc.textSpan.start, length: loc.textSpan.length, newText: newName }] : [];
    });
  }
}
