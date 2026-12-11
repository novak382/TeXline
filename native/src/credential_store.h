#pragma once
#include "json.h"
#include <string>
#include <vector>

namespace texline {

bool isValidCredProfileId(const std::string& profileId);
std::string normalizeCredOrigin(const std::string& rawUrl);
bool credStoreSet(const std::string& profileId, const std::string& secret, const std::string& origin, std::string& err);
bool credStoreGetInternal(const std::string& profileId, const std::string& expectedOrigin, std::string& outSecret, std::string& err);
bool credStoreExists(const std::string& profileId);
bool credStoreDelete(const std::string& profileId);
Json credStoreStatusJson(const std::vector<std::string>& profileIds);
Json credStoreDpapiSelfTest();

} // namespace texline
