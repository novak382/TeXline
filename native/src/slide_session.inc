// A short-lived, preview-only XeTeX input loop. XeTeX and xdvipdfmx are
// unmodified. Neither the open XDV nor the proof PDF is a build artifact.
struct SlideSession {
    PreviewWorker tex;
    std::unique_ptr<PreviewWorker> output, spare;
    uint64_t epoch = 0;
    size_t border = 0;
    int pages = 0, turns = 0;
    static constexpr size_t maxXdv = 8 * 1024 * 1024;

    // Short typing gaps stay hot. During a reading pause, keep the loaded
    // class but let Windows reclaim the two idle working sets. This does not
    // release commit; the hard deadline and the pressure event do that.
    static constexpr auto lifetime = std::chrono::seconds(60);
    static constexpr auto trimDelay = std::chrono::seconds(5);
    static constexpr size_t MiB = 1024 * 1024, standbyBudget = 304 * MiB;
    TimePoint converterStarted{}, trimAt{}, retireAt{};
    UniquePipe pressure;
    bool trimmed = false;

    SlideSession() {
        pressure.value = CreateMemoryResourceNotification(LowMemoryResourceNotification);
    }

    bool canStandBy() const {
        BOOL low = FALSE;
        if (pressure.value && QueryMemoryResourceNotification(pressure.value, &low) && low) return false;
        MEMORYSTATUSEX mem{};
        mem.dwLength = sizeof(mem);
        return !GlobalMemoryStatusEx(&mem) ||
            (mem.ullAvailPhys >= 768ull * 1024 * 1024 && mem.ullAvailPageFile >= 512ull * 1024 * 1024);
    }

    void standby() {
        const auto now = PreviewClock::now();
        trimAt = now + trimDelay;
        retireAt = now + lifetime;
        trimmed = false;
    }

    bool withinLimits() const {
        return turns < 24 && pages < 88 && border < 6 * MiB;
    }

    size_t peakPair() {
        size_t peak = 0;
        for (auto* child : {&tex.proc, &output->converter}) {
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION usage{};
            if (!QueryInformationJobObject(child->job.value, JobObjectExtendedLimitInformation,
                                           &usage, sizeof(usage), nullptr)) return standbyBudget;
            peak += usage.PeakJobMemoryUsed;
        }
        return peak;
    }

    // Called exclusively on the coordinator. Never touch a foreground job
    // or prolong the lease on caret movement and unrelated notifications.
    bool trim() {
        if (!output || !canStandBy() || peakPair() >= standbyBudget) return false;
        for (HANDLE process : {tex.proc.process.value, output->converter.process.value}) {
            if (WaitForSingleObject(process, 0) != WAIT_TIMEOUT) return false;
            SetPriorityClass(process, BELOW_NORMAL_PRIORITY_CLASS);
            SetProcessWorkingSetSize(process, SIZE_T(-1), SIZE_T(-1));
        }
        trimmed = true;
        return true;
    }

    bool directory(const PreviewConfig& c, PreviewWorker& worker) {
        std::error_code ec;
        if (worker.key.empty() || !safePreviewPath(c.previews)) return false;
        fs::create_directories(c.previews, ec);
        auto path = c.previews / utf8ToWide(worker.key);
        if (ec || !fs::create_directory(path, ec) || !safePreviewPath(path)) return false;
        worker.dir = path;
        return true;
    }

    bool primeOutput(const PreviewConfig& c) {
        if (spare && WaitForSingleObject(spare->converter.process.value, 0) == WAIT_TIMEOUT) {
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION normal{};
            normal.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            JOBOBJECT_EXTENDED_LIMIT_INFORMATION usage{};
            if (QueryInformationJobObject(spare->converter.job.value, JobObjectExtendedLimitInformation,
                                         &usage, sizeof(usage), nullptr) &&
                usage.PeakJobMemoryUsed + 2 * MiB < usage.JobMemoryLimit &&
                SetInformationJobObject(spare->converter.job.value, JobObjectExtendedLimitInformation,
                                        &normal, sizeof(normal))) {
                output = std::move(spare);
                return true;
            }
        }
        spare.reset();
        converterStarted = PreviewClock::now();
        output = std::make_unique<PreviewWorker>();
        if (!directory(c, *output) || !output->primeConverter(c)) { output.reset(); return false; }
        output->splitXdv = true;
        return true;
    }

    // Each converter serves a single proof. Start its replacement during
    // the current edit, never when parked or while still catching up. Allow
    // room for rendering and cap the overlap before the new process starts.
    void overlap(const PreviewConfig& c) {
        const auto now = PreviewClock::now();
        if (now - converterStarted < std::chrono::seconds(2) || !canStandBy() ||
            turns >= 23 || pages >= 86 || peakPair() > standbyBudget - 24 * MiB) return;
        auto slot = std::make_unique<PreviewWorker>();
        if (!directory(c, *slot) || !slot->primeConverter(c, false, 16 * MiB)) return;
        slot->splitXdv = true;
        converterStarted = now;
        spare = std::move(slot);
    }

    bool launch(const PreviewConfig& c, const std::atomic<uint64_t>& generation) {
        const auto start = PreviewClock::now();
        if (!directory(c, tex)) return false;
        for (auto ext : kSlideAux) {
            const auto from = c.cache / (c.root.stem().wstring() + ext);
            if (GetFileAttributesW(from.c_str()) == INVALID_FILE_ATTRIBUTES) {
                const DWORD error = GetLastError();
                if (error == ERROR_FILE_NOT_FOUND || error == ERROR_PATH_NOT_FOUND) continue;
                return false;
            }
            std::string data;
            if (!safePreviewPath(from) || !readFileBytesFastW(from.wstring(), data, 4 * 1024 * 1024, true)
                || !previewWrite(tex.dir / (std::wstring(L"driver") + ext), data)) return false;
        }
        if (previewHash(c) != c.hash) return false;
        // A private fence page flushes complete pages through XeTeX's double
        // buffer. Its special is an inert PDF comment. The fence itself is
        // never presented. Recursion, not TeX's \loop, keeps users' loops local.
        const std::string input = c.preamble + "\n\\begin{document}\n"
            "\\begingroup\\catcode37=12\n"
            "\\gdef\\TeXlineSlideRead{\\typeout{TLS-" + tex.key + "}\\read-1 to\\TeXlineSlideGo\n"
            "\\begingroup\\input{piece.tex}\\clearpage\\endgroup\n"
            "\\shipout\\vbox{\\special{pdf:content %TL-" + tex.key + std::string(24576, 'x') + "}}\n"
            "\\TeXlineSlideRead}\n\\endgroup\\TeXlineSlideRead\n";
        TimePoint ack;
        if (!previewWrite(tex.dir / L"driver.tex", input) || generation.load() != epoch ||
            !tex.proc.launch(c, tex.dir, L"-no-pdf -interaction=scrollmode driver.tex") ||
            !primeOutput(c) || !tex.proc.drain("TLS-" + tex.key, true, ack, generation, epoch, 75)) return false;
        tex.readyMs = elapsedMs(start);
        return true;
    }

    // Validate the chain of BOP back-pointers all the way to the preamble.
    // Use a copy ending at a real EOP with a streaming XDV postamble. The
    // converter receives all preceding font definitions and PGF resources.
    bool snapshot(std::string& data, int& first) {
        if (!safePreviewPath(tex.dir) || !readFileBytesFastW((tex.dir / L"driver.xdv").wstring(), data, maxXdv, true) ||
            data.size() < 60 || data[0] != char(247) || data[1] != 7) return false;
        const auto marker = data.rfind("pdf:content %TL-" + tex.key);
        if (marker == data.npos || marker <= border) return false;
        auto word = [&](size_t pos) {
            uint32_t n = 0;
            for (int j = 0; j < 4; ++j) n = (n << 8) | uint8_t(data[pos + j]);
            return n;
        };
        const size_t pre = 15 + uint8_t(data[14]);
        size_t cut = marker;
        int total = 0;
        while (cut > pre && cut > border && marker - cut < 65536) {
            --cut;
            if (data[cut] != char(139) || data[cut-1] != char(140) || cut + 45 > marker) continue;
            auto pos = cut;
            int count = 0;
            bool fence = !border;
            while (pos >= pre && data[pos] == char(139) && count <= 128) {
                const auto prev = word(pos + 41);
                if (pos == border) fence = true;
                if (prev == 0xffffffffu) {
                    if (pos == pre && fence) total = count;
                    break;
                }
                if (prev < pre || prev + uint64_t(46) > pos || data[pos-1] != char(140)) break;
                ++count;
                pos = prev;
            }
            if (total) break;
        }
        first = pages ? pages + 2 : 1;
        if (total < first || total > 128 || total - first >= 40) return false;
        const auto last = word(cut + 41);
        data.resize(cut);
        auto put = [&](uint32_t x) { for (int i = 24; i >= 0; i -= 8) data.push_back(char(x >> i)); };
        data.push_back(char(248)); put(last);
        data.append(data, 2, 12); // numerator, denominator and magnification
        put(0x3fffffffu); put(0x3fffffffu);
        put((1024u << 16) | uint32_t(total));
        data.push_back(char(249)); put(uint32_t(cut)); data.push_back(7);
        data.append(4 + (4 - data.size() % 4) % 4, char(223));
        pages = total;
        border = cut;
        ++turns;
        return true;
    }

    enum Result { Failed, Superseded, Discarded, Converted };

    Result run(const PreviewConfig& c, const Fragment& f, const std::atomic<uint64_t>& generation,
               const std::atomic<int>& revision, Json& result) {
        const auto start = PreviewClock::now();
        auto& proc = tex.proc;
        proc.tail.clear();
        DWORD n = 0;
        TimePoint ack;
        int first = 0;
        std::string stream;
        SetPriorityClass(proc.process.value, NORMAL_PRIORITY_CLASS);
        if (!output || generation.load() != epoch || !safePreviewPath(tex.dir)) return Failed;
        result["fallbackReason"] = "slide-input";
        // Only the disposable piece inside this worker is replaced. Each
        // completed read is acknowledged before the next edit can be written.
        if (!previewWrite(tex.dir / L"piece.tex", f.piece, turns > 0) ||
            !WriteFile(proc.input.value, "go\n", 3, &n, nullptr) || n != 3) return Failed;
        overlap(c);
        result["fallbackReason"] = "slide-tex";
        if (!proc.drain("TLS-" + tex.key, true, ack, generation, epoch, 10)) return Failed;
        result["fallbackReason"] = "slide-pages";
        if (!snapshot(stream, first)) return Failed;
        // Keep the validated page chain and all preceding XDV resources.
        // A newer edit can still use this untouched, already hot converter.
        if (revision.load() != f.revision) {
            spare.reset();
            return Superseded;
        }
        result["fallbackReason"] = "slide-pdf";
        // Only cancel the disposable PDF converter. Acknowledged XeTeX
        // input and the validated XDV chain stay available to the next edit.
        const bool converted = output->convert(generation, epoch, nullptr, L"driver", {}, &stream,
                                               &revision, f.revision);
        if (generation.load() != epoch) return Failed;
        if (revision.load() != f.revision) return Discarded;
        if (!converted) return Failed;
        const auto file = output->dir / L"driver.pdf";
        std::string pdf;
        if (!readFileBytesFastW(file.wstring(), pdf, 24 * 1024 * 1024, true) ||
            !pdf.starts_with("%PDF-") || !trimSv(pdf).ends_with("%%EOF")) return Failed;
        result["resumedSlide"] = trimmed;
        result["previewPage"] = first;
        result["slidePages"] = pages - first + 1;
        result["workerReadyMs"] = tex.readyMs;
        result["executionMs"] = elapsedMs(start);
        result["finalTailMs"] = elapsedMs(ack);
        result["pdfPath"] = wideToUtf8(file.wstring());
        result["outcome"] = "ok";
        result.obj.erase("fallbackReason");
        return Converted;
    }
};
