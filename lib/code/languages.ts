// Syntax for every common language. The web languages are built in (cm.ts); the rest load the first time a file of theirs
// is shown (CodeMirror's language-data: 140+ languages, one small download each).
import { completeAnyWord, type CompletionContext, type CompletionSource } from "@codemirror/autocomplete";
import { LanguageDescription, syntaxTree, type LanguageSupport } from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { Compartment, EditorState, Facet, type Extension } from "@codemirror/state";
import { ViewPlugin, type EditorView } from "@codemirror/view";
import { hasLibrary, libraryHas, librarySource } from "./libraries";
import { LANGUAGE_LABEL, type LanguageId } from "./text";

const BY_ID: Partial<Record<LanguageId, string>> = { c: "C", cpp: "C++", java: "Java", rust: "Rust", go: "Go", shell: "Shell", yaml: "YAML", toml: "TOML" };
// Files the list doesn't know, with a language whose syntax is close enough to colour them well.
const CLOSE: [RegExp, string, string][] = [
  [/\.(ex|exs)$/i, "Ruby", "Elixir"], [/\.nim$/i, "Python", "Nim"], [/\.zig$/i, "Rust", "Zig"], [/\.sol$/i, "Java", "Solidity"], [/\.(tf|tfvars|hcl)$/i, "Nginx", "Terraform"],
  [/\.(asm|s)$/i, "Gas", "Assembly"], [/\.(glsl|frag|vert|hlsl)$/i, "C", "GLSL"], [/\.(ino|pde)$/i, "C++", "Arduino"], [/\.(mm|m)$/i, "Objective-C", "Objective-C"], [/\.(bat|cmd)$/i, "PowerShell", "Batch"],
  [/\.(graphql|gql|prisma)$/i, "Swift", "GraphQL"], [/^\.(gitignore|dockerignore|editorconfig|npmrc|gitattributes)$|\.(conf|cfg)$/i, "Properties files", "Config"],
];

/** The language of a file that isn't built in, with the name to show; null for plain text. */
export function describeLanguage(path: string, id: LanguageId): { name: string; description: LanguageDescription } | null {
  const file = path.split("/").pop() ?? path;
  const find = (name: string) => languages.find((l) => l.name === name);
  if (BY_ID[id]) {
    const d = find(BY_ID[id]!);
    return d ? { name: LANGUAGE_LABEL[id], description: d } : null;
  }
  if (id !== "plaintext") return null;
  const close = CLOSE.find(([re]) => re.test(file));
  if (close) return { name: close[2], description: find(close[1])! };
  const d = LanguageDescription.matchFilename(languages, file);
  return d ? { name: d.name, description: d } : null;
}
export const languageName = (path: string, id: LanguageId) => describeLanguage(path, id)?.name ?? LANGUAGE_LABEL[id];

const slot = new Compartment();
export const languageLoaded = (state: EditorState) => !!(slot.get(state) as { language?: unknown } | undefined)?.language;

/** Syntax for a file: at once when it was loaded before, else as soon as it arrives. */
export function lateLanguage(path: string, id: LanguageId): Extension {
  const found = describeLanguage(path, id);
  if (!found) return [];
  const { description, name } = found;
  return [
    slot.of(description.support ?? []),
    description.support ? [] : ViewPlugin.fromClass(class {
      gone = false;
      constructor(view: EditorView) {
        description.load().then((support: LanguageSupport) => {
          if (!this.gone && !languageLoaded(view.state)) view.dispatch({ effects: slot.reconfigure(support) });
        }, () => {}); // offline: the text stays uncoloured and works as before
      }
      destroy() {
        this.gone = true;
      }
    }),
    wordHelp(name),
  ];
}

// ---------------------------------------------------------------- words to complete

const C = "auto break case char const continue default do double else enum extern float for goto if inline int long register return short signed sizeof static struct switch typedef union unsigned void volatile while #include #define printf scanf malloc free NULL";
const KEYWORDS: Record<string, string> = {
  C,
  "C++": `${C} bool catch class constexpr cout cin delete endl explicit false friend mutable namespace new noexcept nullptr operator override private protected public string template this throw true try typename using vector virtual std map set pair unique_ptr shared_ptr`,
  Arduino: `${C} setup loop digitalWrite digitalRead analogRead analogWrite pinMode delay Serial INPUT OUTPUT HIGH LOW true false`,
  Java: "abstract boolean break byte case catch char class continue default do double else enum extends false final finally float for if implements import instanceof int interface long new null package private protected public record return short static super switch synchronized this throw throws true try var void while String System ArrayList HashMap Scanner Integer Math List Map",
  "C#": "abstract as async await base bool break case catch char class const continue decimal default do double else enum false finally float for foreach if in int interface internal is long namespace new null object out override private protected public readonly record ref return sealed static string struct switch this throw true try using var virtual void while Console WriteLine ReadLine List Dictionary",
  Go: "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var bool byte error float64 int int64 string rune nil true false append len make new panic fmt Println Printf",
  Rust: "as async await break const continue crate else enum false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type unsafe use where while bool char f64 i32 i64 str String u8 usize Vec Option Some None Result Ok Err println! vec! format!",
  Kotlin: "abstract as break by catch class companion continue data do else enum false final finally for fun if import in init interface internal is lateinit null object open override package private protected public return sealed super suspend this throw true try typealias val var when while Boolean Double Int List Long Map String println readln listOf mapOf",
  Swift: "as break case catch class continue default defer do else enum extension false fileprivate final for func guard if import in init inout internal is let nil override private protocol public repeat return self Self static struct super switch throw throws true try var where while Array Bool Dictionary Double Int String print readLine",
  Dart: "abstract as async await break case catch class const continue default do dynamic else enum extends extension false final finally for if implements import in is late mixin new null override required return static super switch this throw true try var void while with bool double int List Map String print",
  PHP: "abstract and array as break case catch class const continue declare default do echo else elseif extends false final finally fn for foreach function global if implements include instanceof interface isset match namespace new null or private protected public readonly require require_once return static switch this throw trait true try unset use var while strlen count explode implode",
  Ruby: "alias and attr_accessor attr_reader begin break case class def defined? do else elsif end ensure extend false for gets if in include initialize module new next nil not or private protected public puts raise require rescue return self super then true unless until when while yield each map select",
  Shell: "if then else elif fi for in do done while until case esac function return exit export local readonly source echo printf read cd ls cp mv rm mkdir grep sed awk cat test set shift trap",
  SQL: "", // its own package completes it
  Lua: "and break do else elseif end false for function goto if in local nil not or repeat return then true until while print pairs ipairs require table string math",
  R: "break else FALSE for function if in Inf NA NULL next repeat return TRUE while c data.frame library print cat paste mean sum length list matrix",
  Scala: "abstract case catch class def do else enum extends extension false final finally for given if implicit import lazy match new null object override package private protected return sealed super then this throw trait true try type using val var while with yield println",
  Haskell: "case class data deriving do else if import in infix instance let module newtype of then type where main putStrLn print return Maybe Just Nothing IO Int String",
  Elixir: "after alias case catch cond def defmodule defp defstruct do else end false fn for if import in nil quote raise receive require rescue true try unless use when with IO.puts Enum",
};
const helpers = new Map<string, Extension>();
/** The language's own words and the ones already in the file. One lasting source each (see snippetSource). */
function wordHelp(name: string): Extension {
  let help = helpers.get(name);
  if (!help) {
    const list = KEYWORDS[name]?.split(" ").filter(Boolean).map((label) => ({ label, type: "keyword" }));
    const own: CompletionSource = (ctx) => {
      const word = ctx.matchBefore(/(?:^|[^\w.:>])#?\w+$/); // not after a dot
      if (!word) return null;
      const from = word.from + (/^[\w#]/.test(word.text) ? 0 : 1);
      return { from, options: list!.filter((o) => !libraryHas(name, o.label)), validFor: /^#?\w*$/ };
    };
    const sources: CompletionSource[] = [...(list?.length ? [own] : []), ...(hasLibrary(name) ? [librarySource(name, syntaxAt, serverAnswers)] : []), completeAnyWord];
    help = dataOf(sources.map((autocomplete) => ({ autocomplete })));
    helpers.set(name, help);
  }
  return help;
}
const syntaxAt = (ctx: CompletionContext) => syntaxTree(ctx.state).resolveInner(ctx.pos, -1).name;
/** Set while a language server gives the suggestions for a file, so the same names aren't listed twice. */
export const serverKnows = Facet.define<() => boolean, () => boolean>({ combine: (v) => v[0] ?? (() => false) });
const serverAnswers = (ctx: CompletionContext) => ctx.state.facet(serverKnows)();
/** Python's syntax is built in, so its library is added on its own. */
export const pythonLibrary: Extension = EditorState.languageData.of(() => PYTHON_DATA);
const PYTHON_DATA = [{ autocomplete: librarySource("Python", syntaxAt, serverAnswers) }];
const dataOf = (data: { autocomplete: CompletionSource }[]): Extension => EditorState.languageData.of(() => data);
