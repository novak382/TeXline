#pragma once
#include "json.h"
#include <memory>

namespace texline {
class LocalAgentControl {
public:
    using Emit = void (*)(const Json&);
    explicit LocalAgentControl(Emit onRequest, Emit onActivity = nullptr);
    ~LocalAgentControl();
    void stop();
    Json status();
    Json setEnabled(const Json&);
    Json setWorkspace(const Json&);
    // The caller owns this handle and must read from it without reopening the path.
    HANDLE openPaperSource(const Json&);
    Json reply(const Json&);
    Json control(const Json&, bool fromEditor);

    static Json detectClients();
    static Json writeClientConfig(const Json&);
    static Json setCliPath(bool);
    static Json testMcp();
    static int headless(int argc, wchar_t** argv);
private:
    struct State;
    std::unique_ptr<State> state;
};
} // namespace texline
