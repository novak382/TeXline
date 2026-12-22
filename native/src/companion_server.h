#pragma once
#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>

namespace texline {
struct Json;

// start, inverse and stop belong to the owner thread. The sink can be called
// from worker threads and must enqueue, never call back into the server.
class NativeCompanionServer {
public:
    struct Options {
        std::string host, file, distDir;
        std::optional<std::string> token;
        uint16_t port = 17921;
        bool remember = true, display = false;
    };
    using Sink = std::function<void(Json)>;
    NativeCompanionServer();
    ~NativeCompanionServer();
    std::string start(const Options&, Sink);
    bool inverse(const Json&);
    void pdfClosed();
    void stop();
    explicit operator bool() const { return bool(state); }
private:
    struct State;
    std::unique_ptr<State> state;
};
} // namespace texline
