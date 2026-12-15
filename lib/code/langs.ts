// Lightweight StreamLanguage highlighters for C, C++, Java, Rust and Go (built on @codemirror/language).
import { StreamLanguage, type StringStream } from "@codemirror/language";

type LangSpec = { keywords: Set<string>; types: Set<string>; atoms: Set<string>; hashDirectives?: boolean; rawStrings?: boolean };

function clike(spec: LangSpec) {
  return StreamLanguage.define<{ inComment: boolean }>({
    startState: () => ({ inComment: false }),
    token(stream: StringStream, state) {
      if (state.inComment) {
        if (stream.skipTo("*/")) { stream.next(); stream.next(); state.inComment = false; }
        else stream.skipToEnd();
        return "blockComment";
      }
      if (stream.eatSpace()) return null;
      if (stream.match("//")) { stream.skipToEnd(); return "lineComment"; }
      if (stream.match("/*")) {
        if (!stream.skipTo("*/")) state.inComment = true;
        else { stream.next(); stream.next(); }
        return "blockComment";
      }
      if (spec.hashDirectives && stream.peek() === "#") { stream.skipToEnd(); return "keyword"; }
      if (spec.rawStrings && stream.peek() === "`") {
        stream.next();
        while (!stream.eol() && stream.next() !== "`") {}
        return "string";
      }
      const ch = stream.peek();
      if (ch === '"' || ch === "'") {
        const quote = stream.next()!;
        let esc = false;
        while (!stream.eol()) {
          const c = stream.next()!;
          if (esc) esc = false;
          else if (c === "\\") esc = true;
          else if (c === quote) break;
        }
        return "string";
      }
      if (/\d/.test(ch ?? "")) {
        stream.match(/^(?:0x[\da-fA-F_]+|0b[01_]+|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d+)?[uUlLfF]*)/);
        return "number";
      }
      if (/[a-zA-Z_$]/.test(ch ?? "")) {
        stream.match(/^[a-zA-Z_$\d]+/);
        const word = stream.current();
        if (spec.keywords.has(word)) return "keyword";
        if (spec.types.has(word)) return "typeName";
        if (spec.atoms.has(word)) return "atom";
        if (stream.peek() === "(") return "function";
        return "variableName";
      }
      stream.next();
      return null;
    },
  });
}

const C_KW = "auto break case const continue default do else enum extern for goto if inline register restrict return sizeof static struct switch typedef union volatile while";
const C_TY = "void char short int long float double signed unsigned bool _Bool size_t ssize_t uint8_t uint16_t uint32_t uint64_t int8_t int16_t int32_t int64_t FILE";
const CPP_KW = `${C_KW} alignas alignof and bitor catch class compl concept consteval constexpr constinit co_await co_return co_yield decltype delete dynamic_cast explicit export friend mutable namespace new noexcept not operator or override final private protected public reinterpret_cast static_assert static_cast template this throw try typeid typename using virtual xor`;
const CPP_TY = `${C_TY} string vector map unordered_map set optional variant unique_ptr shared_ptr auto`;
const JAVA_KW = "abstract assert break case catch class const continue default do else enum extends final finally for goto if implements import instanceof interface native new package private protected public return static strictfp super switch synchronized this throw throws transient try void volatile while record sealed permits var";
const JAVA_TY = "boolean byte char double float int long short String Object List Map Set Integer Long Double Boolean Optional";
const RUST_KW = "as async await break const continue crate dyn else enum extern fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait type unsafe use where while";
const RUST_TY = "bool char str i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize f32 f64 String Vec Option Result Box Arc Rc HashMap HashSet";
const GO_KW = "break case chan const continue default defer else fallthrough for func go goto if import interface map package range return select struct switch type var";
const GO_TY = "bool byte complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr any comparable";

const words = (s: string) => new Set(s.split(" "));

export const cLang = clike({ keywords: words(C_KW), types: words(C_TY), atoms: words("true false NULL"), hashDirectives: true });
export const cppLang = clike({ keywords: words(CPP_KW), types: words(CPP_TY), atoms: words("true false nullptr NULL"), hashDirectives: true });
export const javaLang = clike({ keywords: words(JAVA_KW), types: words(JAVA_TY), atoms: words("true false null") });
export const rustLang = clike({ keywords: words(RUST_KW), types: words(RUST_TY), atoms: words("true false Some None Ok Err") });
export const goLang = clike({ keywords: words(GO_KW), types: words(GO_TY), atoms: words("true false nil iota"), rawStrings: true });
