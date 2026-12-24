// Emmet's own types can't be found through its package.json; these are the parts used here.
declare module "emmet" {
  type Kind = "markup" | "stylesheet";
  export default function expand(abbreviation: string, config: { type: Kind; syntax: string; options: { "output.field"?: (index: number, placeholder: string) => string; "output.indent"?: string } }): string;
  export function extract(line: string, pos: number, options: { type: Kind; lookAhead: boolean }): { abbreviation: string; location: number } | undefined;
}
