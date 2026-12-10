#pragma once
#include "json.h"
#include <functional>
#include <string>

namespace texline {

using AgentEventEmitter = std::function<void(const Json& ev)>;

Json agentDiscoverClis();
void agentDiscoverClisAsync(std::function<void(const Json&)> onDone);
Json agentOpenCliLogin(const std::string& cliId);
Json agentStartCliJob(const std::string& jobId, const std::string& cliId, const std::string& prompt,
                      const std::string& model, const std::string& reasoningEffort, const std::string& serviceTier,
                      AgentEventEmitter emit);
Json agentStartHttpJob(const std::string& jobId, const std::string& provider, const std::string& profileId, const std::string& baseUrl,
                       const std::string& model, const std::string& systemPrompt, const std::string& userPrompt,
                       double temperature, int maxTokens, const std::string& reasoningEffort, AgentEventEmitter emit);
Json agentCancelJob(const std::string& jobId);
void agentShutdownAll();

} // namespace texline
