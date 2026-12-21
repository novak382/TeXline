// One-shot, complete document build. Never use the fragment PDF or a PDF
// from a previous edit. Both the class and auxiliary state have to match
// a successful baseline before publishing. With no baseline a restricted
// worker may seed the first aux files, never the PDF or the SyncTeX map.
namespace warm {
constexpr size_t limit = 4 * 1024 * 1024;
constexpr std::string_view begin = "\\begin{document}";

bool eligible(std::string_view src) {
    const auto pos = src.find(begin);
    if (pos == src.npos || pos > 131072 || src.find("\\end{document}", pos) == src.npos ||
        src.find('\0') != src.npos || src.find("^^") != src.npos) return false;
    bool cls = false;
    auto head = src.substr(0, pos);
    if (head.starts_with("\xef\xbb\xbf")) head.remove_prefix(3);
    while (!head.empty()) {
        auto nl = head.find('\n');
        auto line = trimSv(head.substr(0, nl));
        head = nl == head.npos ? std::string_view{} : head.substr(nl + 1);
        if (line.empty()) continue;
        if (line.starts_with("%")) {
            if (line.starts_with("%&")) return false;
            continue;
        }
        if (auto comment = line.find('%'); comment != line.npos) {
            if (comment && line[comment-1] == '\\') return false;
            line = trimSv(line.substr(0,comment));
        }
        // No arbitrary initialization, user-defined macros, external data
        // or clock-dependent preamble code before the interactive gate.
        auto open = line.find('{');
        if (open == line.npos || line.back() != '}') return false;
        auto cmd = trimSv(line.substr(0, open));
        auto arg = line.substr(open + 1, line.size() - open - 2);
        if (auto bracket = cmd.find('['); bracket != cmd.npos) {
            if (cmd.back() != ']' || cmd.substr(bracket).find_first_of("\\%#{}") != cmd.npos) return false;
            cmd = trimSv(cmd.substr(0, bracket));
        }
        if (!cls && cmd == "\\documentclass") {
            if (arg != "ctexart" && arg != "ctexrep" && arg != "ctexbook" && arg != "article") return false;
            cls = true;
        } else if (cls && cmd == "\\usepackage") {
            static const std::unordered_set<std::string_view> allowed{
                "amsmath","amsthm","amsfonts","amssymb","mathtools","bm","mathrsfs","ctex","xeCJK",
                "fontspec","graphicx","graphics","hyperref","url","xcolor","color","geometry","booktabs",
                "array","multirow","makecell","longtable","enumitem","setspace","fancyhdr","indentfirst",
                "caption","subcaption","float","microtype","inputenc","fontenc","lmodern","textcomp"
            };
            for (;;) {
                auto split = arg.find(',');
                if (!allowed.contains(trimSv(arg.substr(0, split)))) return false;
                if (split == arg.npos) break;
                arg.remove_prefix(split + 1);
            }
        } else if (cls && (cmd == "\\title" || cmd == "\\author" || cmd == "\\date" ||
                           cmd == "\\geometry" || cmd == "\\pagestyle" || cmd == "\\linespread")) {
            if (arg.find_first_of("\\{}#%~") != arg.npos) return false;
        } else if (cls && (cmd == "\\newtheorem" || cmd == "\\newtheorem*")) {
            auto sep = arg.find("}{");
            if (sep == arg.npos || arg.substr(0,sep).find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ") != arg.npos ||
                arg.substr(sep+2).find_first_of("\\{}#%~") != arg.npos) return false;
        } else return false;
    }
    if (!cls || (pos && src[pos-1] != '\n') || pos + begin.size() == src.size() ||
        (src[pos+begin.size()] != '\r' && src[pos+begin.size()] != '\n')) return false;
    for (auto word : {"\\input","\\include","\\import","\\subfile","\\bibliography","\\addbib",
         "\\write","\\read","\\open","\\file","\\special","\\catcode","\\csname","\\directlua",
         "\\IfFile","\\tableofcontents","\\listof","\\makeindex","\\printindex","\\usepackage",
         "\\endinput","\\def","\\let","\\scantokens","\\pdf","\\currfile","\\jobname","\\today",
         "\\year","\\month","\\day","\\immediate","\\endlinechar","\\verbatiminput",
         "\\TeXlineContinue","\\every","\\meaning","\\ifdefined","\\inputlineno","\\shellescape"})
        if (src.substr(pos).find(word) != src.npos) return false;
    for (auto at = src.find("\\time",pos); at != src.npos; at = src.find("\\time",at+5))
        if (src.substr(at,6) != "\\times") return false;
    return true;
}

// Only pre-typeset plain paragraphs from the last successful snapshot.
// Split at an actual blank line, never in a group, environment or formula.
// Stop before the active paragraph. An earlier edit invalidates the slot.
size_t checkpoint(std::string_view src, size_t start, int editLine) {
    if (src.size() < 24576 || src.size() > 512 * 1024) return 0;
    if (editLine < 2) return 0;
    size_t target = 0;
    for (int line = 1; line < editLine; ++line) {
        const auto next = src.find('\n',target);
        if (next == src.npos) break;
        target = next + 1;
    }
    int depth = 0;
    bool math = false;
    size_t cut = 0;
    for (size_t i = start; i < target; ++i) {
        char ch = src[i];
        if (ch == '\\') {
            size_t j = i + 1;
            while (j < src.size() && ((src[j] >= 'A' && src[j] <= 'Z') || (src[j] >= 'a' && src[j] <= 'z'))) ++j;
            auto word = src.substr(i+1,j-i-1);
            if (word.empty()) {
                if (j >= src.size() || std::string_view("|%{}_$,;! ").find(src[j]) == src.npos) break;
                i = j;
            } else {
                static const std::unordered_set<std::string_view> allowed{
                    "section","subsection","subsubsection","label","ref","eqref","emph","textbf","textit",
                    "frac","sqrt","sum","prod","max","min","lim","log","exp","sin","cos","sup","inf",
                    "left","right","top","times","cdot","le","leq","ge","geq","in","to","mathbb","mathbf",
                    "alpha","beta","gamma","delta","epsilon","theta","sigma","lambda","mu","pi","rho","tau","phi","omega"
                };
                if (!allowed.contains(word)) break;
                i = j-1;
            }
        } else if (ch == '{') ++depth;
        else if (ch == '}') { if (--depth < 0) break; }
        else if (ch == '$') math = !math;
        else if (ch == '%' || ch == '#' || ch == '&') break;
        else if (ch == '\n' && i > start && !math && !depth &&
                 (src[i-1] == '\n' || (src[i-1] == '\r' && src[i-2] == '\n'))) cut = i+1;
    }
    return cut > start + 8192 ? cut : 0;
}

bool stockDirectory(const fs::path& dir) {
    std::error_code ec;
    for (fs::directory_iterator it(dir, ec), end; !ec && it != end; it.increment(ec)) {
        auto ext = toLowerWide(it->path().extension().wstring());
        if (ext == L".cls" || ext == L".sty" || ext == L".def" || ext == L".cfg" ||
            ext == L".clo" || ext == L".fd" || ext == L".fmt" || ext == L".cnf" ||
            ext == L".ldf" || ext == L".map" || ext == L".ini" || ext == L".ltx") return false;
    }
    return !ec;
}

// Keep the engine's XDV coordinates AND its native one-inch offsets.
// Only translate the temporary input names and recompute byte anchors.
bool sync(const PreviewConfig& c, const fs::path& dir, const std::wstring& stem) {
    std::string raw;
    if (!readFileBytesFastW((dir / (stem + L".synctex")).wstring(), raw, 64 * 1024 * 1024, true) ||
        !raw.starts_with("SyncTeX Version:1") || !raw.ends_with("Post scriptum:\n")) return false;
    std::string mapped;
    mapped.reserve(raw.size() + 512);
    size_t anchor = 0;
    std::string bodyTag;
    bool root = false;
    std::string_view rest(raw);
    while (!rest.empty()) {
        auto n = rest.find('\n');
        if (n == rest.npos) return false;
        auto line = rest.substr(0,n);
        rest.remove_prefix(n+1);
        if (line.starts_with("!")) {
            auto here = mapped.size();
            mapped += "!" + std::to_string(here - anchor);
            anchor = here;
        } else if (line.starts_with("Input:")) {
            auto sep = line.find(':',6);
            if (sep == line.npos) return false;
            auto file = fs::path(utf8ToWide(std::string(line.substr(sep+1)))).lexically_normal();
            if (file.is_relative()) file = dir / file;
            if (toLowerWide(file.parent_path().wstring()) == toLowerWide(dir.wstring())) {
                mapped.append(line.substr(0,sep+1));
                if (file.filename() == L"body.tex") {
                    bodyTag = std::string(line.substr(6,sep-6)) + ",";
                    mapped += wideToUtf8((c.cache / (stem + L".built-source.tex")).generic_wstring());
                } else if (file.filename() == L"prefix.tex") {
                    if (!line.starts_with("Input:1:")) return false;
                    root = true;
                    mapped += wideToUtf8(c.root.generic_wstring());
                } else mapped += wideToUtf8((c.cache / file.filename()).generic_wstring());
            } else mapped.append(line);
        } else if (!bodyTag.empty() && line.size() > bodyTag.size() && line.substr(1).starts_with(bodyTag)) {
            // Both pieces are from the same logical input, including inverse
            // lookups before and after a page break spanning the checkpoint.
            mapped.push_back(line[0]);
            mapped += "1,";
            mapped.append(line.substr(1+bodyTag.size()));
        } else mapped.append(line);
        mapped.push_back('\n');
    }
    if (!root || bodyTag.empty() || !anchor) return false;
    z_stream z{};
    if (deflateInit2(&z, 1, Z_DEFLATED, 15+16, 8, Z_DEFAULT_STRATEGY) != Z_OK) return false;
    std::string gzip(deflateBound(&z, mapped.size()), '\0');
    z.next_in = reinterpret_cast<Bytef*>(mapped.data()); z.avail_in = mapped.size();
    z.next_out = reinterpret_cast<Bytef*>(gzip.data()); z.avail_out = gzip.size();
    const bool ok = deflate(&z, Z_FINISH) == Z_STREAM_END;
    gzip.resize(z.total_out);
    deflateEnd(&z);
    return ok && previewWrite(dir / L"result.gz", gzip);
}

struct Document {
    PreviewConfig c;
    PreviewWorker w;
    std::wstring stem;
    std::string prefix, aux, outline;
    std::string leading;
    bool seedOnly = false;
    bool stable(const fs::path& base) const {
        return readTextFileLimited(base / (stem + L".aux"), limit, true) == aux &&
               readTextFileLimited(base / (stem + L".out"), limit, true) == outline;
    }
    bool run(const fs::path& snapshot, const std::atomic<bool>& stop, std::string& log) {
        auto src = readTextFileLimited(snapshot, limit, true);
        if (!src.starts_with(prefix) || !eligible(src) || !stable(c.cache) ||
            !stockDirectory(c.root.parent_path()) || !stockDirectory(c.cache) ||
            !safePreviewPath(w.dir) || stop.load()) return false;
        const bool checkpointHit = !leading.empty();
        const auto& lead = checkpointHit ? leading : prefix;
        if (!src.starts_with(lead)) return false;
        const auto& dir = w.dir;
        std::string body;
        for (char ch : lead) if (ch == '\n') body += "%\n";
        body.append(src, lead.size());
        if (!previewWrite(dir / L"body.tex", body)) return false;
        auto& proc = w.proc;
        SetPriorityClass(proc.process.value, NORMAL_PRIORITY_CLASS);
        DWORD sent = 0;
        if (!WriteFile(proc.input.value,"go\n",3,&sent,nullptr) || sent != 3) return false;
        proc.input.close();
        TimePoint ready;
        const std::atomic<uint64_t> epoch{0};
        if (!proc.drain("TXL-BODY-" + w.key, false, ready, epoch, 0, 20, &stop) ||
            ready == TimePoint{} || stop.load() || !stable(c.cache) || !safePreviewPath(dir)) return false;
        if (seedOnly) {
            // No replacement, and no publication. The normal build always
            // runs next, including its full convergence and error checks.
            const auto seed = [&](const wchar_t* ext) {
                auto file = stem + ext;
                uint64_t stamp, size;
                return statRegularFileW((dir / file).wstring(), stamp, size) && size <= limit &&
                    MoveFileW((dir / file).c_str(), (c.cache / file).c_str());
            };
            if (seed(L".aux")) {
                seed(L".out");
                log += "=== TeXline warm auxiliary pass ===\n";
            }
            return false;
        }
        if (hasExplicitRerunWarning(proc.tail) || !stable(dir)) return false;
        // Compress the independent SyncTeX stream while xdvipdfmx embeds fonts.
        auto mapping = std::async(std::launch::async, [&] { return sync(c,dir,stem); });
        if (!w.convert(epoch, 0, &stop, stem, dir) || stop.load() || !mapping.get()) return false;
        if (!w.splitXdv && stem != L"driver" && !MoveFileW((w.dir / (stem + L".pdf")).c_str(), (w.dir / L"driver.pdf").c_str())) return false;
        std::string pdf;
        if (!readFileBytesFastW((w.dir / L"driver.pdf").wstring(),pdf,64*1024*1024,true) ||
            !pdf.starts_with("%PDF-") || !trimSv(pdf).ends_with("%%EOF") ||
            stop.load()) return false;
        // Both renames are private to the leased cache. The normal publisher
        // alone is responsible for promoting a successful build to the project.
        const auto promote = [&](const fs::path& from, const std::wstring& ext, const fs::path& base) {
            const auto dst = c.cache / (stem + ext);
            return !isRedirectingReparsePointW(dst.wstring()) &&
                MoveFileExW((base / from).c_str(), dst.c_str(), MOVEFILE_REPLACE_EXISTING);
        };
        if (!promote(L"result.gz", L".synctex.gz", dir) || !promote(L"driver.pdf", L".pdf", w.dir)) return false;
        promote(stem + L".log", L".log", dir);
        log = std::string(!checkpointHit ? "=== TeXline warm document ===\n" :
                          "=== TeXline warm document (paragraphs) ===\n") + proc.tail + w.converter.tail;
        return true;
    }
};
} // namespace warm

void primeDocument(const PreviewConfig& c, TexStartup& startup) {
    const auto engine = toLowerWide(fs::path(c.engine).filename().wstring());
    if (c.slides || (engine != L"xelatex.exe" && engine != L"pdflatex.exe") ||
        !warm::stockDirectory(c.root.parent_path()) || !warm::stockDirectory(c.cache)) return;
    auto stem = c.root.stem().wstring();
    if (stem.empty() || stem.find_first_not_of(L"abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-") != std::wstring::npos) return;
    auto past = readTextFileLimited(c.cache / (stem + L".built-source.tex"),warm::limit,true);
    const bool first = past.empty() && c.cjk && engine == L"xelatex.exe";
    if (first) {
        std::error_code ec;
        for (auto base : {c.cache, c.root.parent_path()}) {
            for (auto ext : {L".aux",L".out",L".toc",L".bbl",L".bcf",L".lof",L".lot"})
                if (fs::exists(base / (stem + ext), ec) || ec) return;
        }
        past = readTextFileLimited(c.root, warm::limit, true);
    }
    if (!warm::eligible(past)) return;
    auto doc = std::make_shared<warm::Document>();
    doc->c = c; doc->stem = stem; doc->seedOnly = first;
    doc->prefix = past.substr(0,past.find(warm::begin)+warm::begin.size());
    doc->aux = readTextFileLimited(c.cache / (stem + L".aux"),warm::limit,true);
    doc->outline = readTextFileLimited(c.cache / (stem + L".out"),warm::limit,true);
    if ((!first && doc->aux.empty()) || doc->aux.find("\\@input") != std::string::npos || doc->aux.find("\\bibdata") != std::string::npos) return;
    auto start = [&](PreviewWorker& w, const std::string& lead) {
        const auto dir = c.previews / utf8ToWide(w.key);
        std::error_code ec;
        if (w.key.empty() || !fs::create_directory(dir,ec) || !safePreviewPath(dir)) return false;
        w.dir = dir;
        const auto driver = lead + "\\typeout{TXL-BODY-" + w.key + "}\\read-1 to\\TeXlineContinue\n\\input{body.tex}\n";
        if (!previewWrite(dir / L"prefix.tex", driver) || (!first && !previewWrite(dir / (stem + L".aux"), doc->aux)) ||
            (!doc->outline.empty() && !previewWrite(dir / (stem + L".out"),doc->outline))) return false;
        w.splitXdv = engine == L"xelatex.exe";
        if (w.splitXdv && !w.primeConverter(c,true)) return false;
        auto env = buildEnvBlockPrepend({}, true, fontCacheFor(c.engine,c.profile), true, true);
        auto cmd = quoteArg(c.engine) + L" -no-shell-escape -halt-on-error -file-line-error -interaction=scrollmode -synctex=-1 -jobname=" +
            stem + (w.splitXdv ? L" -no-pdf" : L"") + L" prefix.tex";
        return w.proc.start(c.engine,dir,cmd,env);
    };
    if (!first && engine == L"xelatex.exe") {
        if (auto cut = warm::checkpoint(past,doc->prefix.size(),c.editLine)) {
            doc->leading = past.substr(0,cut);
            startup.checkpointLine = int(std::count(doc->leading.begin(),doc->leading.end(),'\n')) + 1;
        }
    }
    if (!start(doc->w,doc->leading.empty() ? doc->prefix : doc->leading)) return;
    startup.seedOnly = first;
    auto pre = doc->prefix.substr(0,doc->prefix.size()-warm::begin.size());
    std::erase(pre, '\r');
    if (c.cjk && doc->w.splitXdv && doc->leading.empty() && trimSv(pre) == trimSv(c.preamble) &&
        past.find("\\includegraphics") == std::string::npos) {
        startup.fragment = [doc]() -> std::shared_ptr<PreviewWorker> {
            auto& w = doc->w;
            if (!doc->stable(doc->c.cache) || !safePreviewPath(w.dir)) return {};
            w.xdvStem = doc->stem;
            auto body = "\\thispagestyle{empty}\nTeX $x^2+\\sum_{i=1}^n i$ 中文\n\\clearpage\n"
                        "\\input{piece.tex}\n\\typeout{TEXLINE-ACK-" + w.key + "}\n\\end{document}\n";
            if (!previewWrite(w.dir / L"body.tex", body)) return {};
            return {doc, &w};
        };
    }
    startup.ready = [doc, seen = false]() mutable {
        if (seen) return true;
        std::string buf(64 * 1024, '\0');
        DWORD n = 0;
        if (!PeekNamedPipe(doc->w.proc.output.value, buf.data(), DWORD(buf.size()), &n, nullptr, nullptr)) return false;
        buf.resize(n);
        return seen = buf.find("TXL-BODY-" + doc->w.key) != buf.npos;
    };
    startup.document = [doc](const fs::path& path, const std::atomic<bool>& stop, std::string& log) {
        return doc->run(path,stop,log);
    };
}
