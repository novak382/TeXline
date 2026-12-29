// Private to the hosted PDF Reader. The page can suggest a leaf name. Only
// a native dialog (or an explicitly isolated verification run) grants a target.
struct SourceVersion {
    BY_HANDLE_FILE_INFORMATION info{};
    FILE_BASIC_INFO basic{};
    bool valid=false;
    uint64_t size() const {
        return (uint64_t(info.nFileSizeHigh)<<32)|info.nFileSizeLow;
    }
    void capture(HANDLE h){
        valid=GetFileInformationByHandle(h,&info)&&
              GetFileInformationByHandleEx(h,FileBasicInfo,&basic,sizeof(basic))&&
              !(info.dwFileAttributes&FILE_ATTRIBUTE_DIRECTORY);
    }
    bool matches(HANDLE h)const{
        SourceVersion other;
        other.capture(h);
        return valid&&other.valid&&
               info.dwVolumeSerialNumber==other.info.dwVolumeSerialNumber&&
               info.nFileIndexHigh==other.info.nFileIndexHigh&&info.nFileIndexLow==other.info.nFileIndexLow&&
               info.nFileSizeHigh==other.info.nFileSizeHigh&&info.nFileSizeLow==other.info.nFileSizeLow&&
               basic.CreationTime.QuadPart==other.basic.CreationTime.QuadPart&&
               basic.ChangeTime.QuadPart==other.basic.ChangeTime.QuadPart&&
               basic.LastWriteTime.QuadPart==other.basic.LastWriteTime.QuadPart;
    }
};

struct OutputCopy {
    static constexpr UINT dialogMessage=WM_APP+4;
    static constexpr UINT copyMessage=WM_APP+5;
    static constexpr UINT_PTR timer=4;
    static constexpr UINT timeout=120000;
    static constexpr size_t chunk=256*1024;
    SourceVersion initial;
    Json id;
    wstring leaf,extension;
    fs::path destination;
    HANDLE src=INVALID_HANDLE_VALUE,temp=INVALID_HANDLE_VALUE;
    vector<HANDLE> dirs;
    uint64_t expected=0,written=0;
    ULONGLONG until=0;
    bool direct=false,choosing=false;
    UINT_PTR serial=0;
    atomic<bool> stop{false};
    thread copier;

    static bool validName(const wstring& name,const wstring& ext){
        if(name.empty()||name.size()>255||name.front()==L' '||name.back()==L' '||name.back()==L'.'||
           name.find_first_of(L"<>:\"/\\|?*")!=wstring::npos||
           any_of(name.begin(),name.end(),[](wchar_t c){return c<32;})||
           _wcsicmp(fs::path(name).extension().c_str(),ext.c_str()))return false;
        auto base=name.substr(0,name.find(L'.'));
        while(!base.empty()&&base.back()==L' ')base.pop_back();
        if(base.empty())return false;
        for(auto& c:base)if(c>=L'a'&&c<=L'z')c-=32;
        if(base==L"CON"||base==L"NUL"||base==L"AUX"||base==L"PRN"||base==L"CONIN$"||base==L"CONOUT$")return false;
        return !(base.size()==4&&(base.starts_with(L"COM")||base.starts_with(L"LPT"))&&
                 wcschr(L"0123456789\u00b9\u00b2\u00b3",base[3]));
    }
    static bool goodId(const Json& token){
        if(token.type==Json::Number)return token.num>=0&&token.num<=9007199254740991.0&&token.num==floor(token.num);
        return token.type==Json::String&&!token.str.empty()&&token.str.size()<=96&&
               token.str.find_first_not_of("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-")==string::npos;
    }
    static void reply(const Json& token,const char* code=nullptr){
        Json j=Json::object();
        j["reader"]="output";j["id"]=token;j["ok"]=!code;
        if(code){
            j["code"]=code;
            if(strcmp(code,"cancelled")==0)j["cancelled"]=true;
        }
        post(j);
    }
    void reset(){
        if(until&&win)KillTimer(win,timer);
        until=0;
        ++serial;
        direct=false;
        if(copier.joinable()){
            stop=true;
            copier.join();
        }
        if(temp!=INVALID_HANDLE_VALUE){
            // Delete only the uncommitted file identified by our exclusive handle.
            FILE_DISPOSITION_INFO dispose{TRUE};
            SetFileInformationByHandle(temp,FileDispositionInfo,&dispose,sizeof(dispose));
            CloseHandle(temp);temp=INVALID_HANDLE_VALUE;
        }
        if(src!=INVALID_HANDLE_VALUE){CloseHandle(src);src=INVALID_HANDLE_VALUE;}
        for(auto h:dirs)CloseHandle(h);
        dirs.clear();
        id=Json();leaf.clear();extension.clear();destination.clear();expected=written=0;
    }
    void finish(const char* error=nullptr){
        auto token=id;
        reset();reply(token,error);
    }
    void acknowledge(){
        until=GetTickCount64()+timeout;
        if(!SetTimer(win,timer,timeout,nullptr)){finish("write");return;}
        reply(id);
    }
    void checkDeadline(){
        // An old WM_TIMER may still be queued after the next chunk arrived.
        if(until&&GetTickCount64()>=until)finish("write");
    }
    bool lockDestination(){
        // Lock ordinary local directories against rename, from the drive root
        // downwards. Reject aliases, alternate data streams and junctions.
        if(!destination.is_absolute()||destination!=destination.lexically_normal()||
           !validName(destination.filename().wstring(),extension))return false;
        auto drive=destination.root_name().native();
        if(drive.size()!=2||drive[1]!=L':'||!((drive[0]>=L'a'&&drive[0]<=L'z')||
            (drive[0]>=L'A'&&drive[0]<=L'Z')))return false;
        auto dir=destination.root_path();
        const auto kind=GetDriveTypeW(dir.c_str());
        if(kind!=DRIVE_FIXED&&kind!=DRIVE_REMOVABLE&&kind!=DRIVE_RAMDISK)return false;
        for(const auto& part:destination.parent_path().relative_path()){
            if(part.empty()||part==L"."||part==L".."||part.native().find(L':')!=wstring::npos||
               part.native().back()==L'.'||part.native().back()==L' '||dirs.size()>=128)return false;
            dir/=part;
            auto h=CreateFileW(dir.c_str(),FILE_READ_ATTRIBUTES,FILE_SHARE_READ|FILE_SHARE_WRITE,
                nullptr,OPEN_EXISTING,FILE_FLAG_BACKUP_SEMANTICS|FILE_FLAG_OPEN_REPARSE_POINT,nullptr);
            if(h==INVALID_HANDLE_VALUE)return false;
            dirs.push_back(h);
            BY_HANDLE_FILE_INFORMATION d{};
            if(!GetFileInformationByHandle(h,&d)||!(d.dwFileAttributes&FILE_ATTRIBUTE_DIRECTORY)||
               (d.dwFileAttributes&FILE_ATTRIBUTE_REPARSE_POINT))return false;
        }
        return true;
    }
    // A verbatim copy bypasses PDF decoding and never passes the bytes through
    // JavaScript. The single worker owns the stream position until joined.
    void copySource(){
        stop=false;
        try {
            copier=thread([this,target=win,request=serial]{
                uint64_t remaining=expected;
                unique_ptr<BYTE[]> block(new(nothrow) BYTE[chunk]);
                while(!stop&&remaining&&block){
                    DWORD bytes=DWORD(min<uint64_t>(remaining,chunk)),n=0;
                    if(!ReadFile(src,block.get(),bytes,&n,nullptr)||n!=bytes||stop||
                       !WriteFile(temp,block.get(),bytes,&n,nullptr)||n!=bytes)break;
                    remaining-=n;
                }
                if(!stop)PostMessageW(target,copyMessage,request,remaining==0&&FlushFileBuffers(temp));
            });
        }catch(...){finish("write");}
    }
    void copied(UINT_PTR request,bool ok){
        if(!direct||request!=serial||!copier.joinable())return;
        copier.join();
        if(!ok){finish("write");return;}
        written=expected;
        commit();
    }
    void chooseTarget(UINT_PTR request){
        if(request!=serial||choosing||id.type==Json::Null||closing||temp!=INVALID_HANDLE_VALUE)return;
        if(!verify.empty()){
            wchar_t flag[2]{};
            if(GetEnvironmentVariableW(L"TEXLINE_READER_TEST_OUTPUT",flag,2)!=1||flag[0]!=L'1'){
                finish("cancelled");return;
            }
            destination=verify/leaf;
        }else{
            vector<wchar_t> name(32768);
            copy(leaf.begin(),leaf.end(),name.begin());
            OPENFILENAMEW of{sizeof(of)};
            of.hwndOwner=win;of.lpstrFile=name.data();of.nMaxFile=DWORD(name.size());
            const auto dialogExt=extension;
            of.lpstrDefExt=dialogExt.c_str()+1;
            of.lpstrFilter=extension==L".pdf"?L"PDF\0*.pdf\0\0":
                           extension==L".png"?L"PNG\0*.png\0\0":
                           extension==L".zip"?L"ZIP\0*.zip\0\0":L"JSON\0*.json\0\0";
            of.Flags=OFN_EXPLORER|OFN_PATHMUSTEXIST|OFN_NOCHANGEDIR|OFN_DONTADDTORECENT|
                     OFN_NODEREFERENCELINKS|OFN_NOTESTFILECREATE;
            choosing=true;
            bool selected=GetSaveFileNameW(&of);
            choosing=false;
            if(!win||closing||request!=serial)return;
            if(!selected){finish(CommDlgExtendedError()?"path":"cancelled");return;}
            destination=fs::path(name.data());
        }

        if(!lockDestination()){finish("path");return;}
        if(GetFileAttributesW(destination.c_str())!=INVALID_FILE_ATTRIBUTES){finish("exists");return;}
        if(GetLastError()!=ERROR_FILE_NOT_FOUND){finish("path");return;}
        // Let the user edit the original outside the reader. Deny changes
        // only during actual copy, after validating the original identity.
        src=CreateFileW(file.c_str(),GENERIC_READ,FILE_SHARE_READ,nullptr,OPEN_EXISTING,FILE_ATTRIBUTE_NORMAL,nullptr);
        if(src==INVALID_HANDLE_VALUE||!initial.matches(src)){finish("changed");return;}
        GUID unique{};
        wchar_t guid[40]{};
        if(FAILED(CoCreateGuid(&unique))||!StringFromGUID2(unique,guid,40)){finish("write");return;}
        auto scratch=destination.parent_path()/(wstring(L".texline-")+guid+L".tmp");
        temp=CreateFileW(scratch.c_str(),GENERIC_WRITE|FILE_READ_ATTRIBUTES|DELETE,0,nullptr,CREATE_NEW,
                         FILE_ATTRIBUTE_HIDDEN|FILE_FLAG_OPEN_REPARSE_POINT,nullptr);
        if(temp==INVALID_HANDLE_VALUE){finish("write");return;}
        if(direct)copySource();
        else acknowledge();
    }
    void append(const string& data){
        if(data.empty()||data.size()>4*((chunk+2)/3)||data.size()%4){finish("invalid");return;}
        size_t end=data.find_first_not_of("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/");
        if(end!=string::npos&&(end<data.size()-2||data.find_first_not_of('=',end)!=string::npos)){
            finish("invalid");return;
        }
        DWORD size=DWORD((data.size()/4)*3);
        vector<BYTE> bytes(size);
        if(!CryptStringToBinaryA(data.data(),DWORD(data.size()),CRYPT_STRING_BASE64|CRYPT_STRING_STRICT,
                                 bytes.data(),&size,nullptr,nullptr)||!size||size>chunk||
           size!=bytes.size()-(end==string::npos?0:data.size()-end)||size>expected-written){
            finish("invalid");return;
        }
        DWORD n=0;
        if(!WriteFile(temp,bytes.data(),size,&n,nullptr)||n!=size){finish("write");return;}
        written+=n;
        acknowledge();
    }
    void commit(){
        if(written!=expected){finish("invalid");return;}
        if(!initial.matches(src)){finish("changed");return;}
        FILE_BASIC_INFO attrs{};
        attrs.FileAttributes=FILE_ATTRIBUTE_NORMAL;
        if(!SetFileInformationByHandle(temp,FileBasicInfo,&attrs,sizeof(attrs))||(!direct&&!FlushFileBuffers(temp))){
            finish("write");return;
        }
        const auto& path=destination.native();
        DWORD bytes=DWORD(path.size()*sizeof(wchar_t));
        vector<BYTE> buffer(sizeof(FILE_RENAME_INFO)+bytes);
        auto rename=reinterpret_cast<FILE_RENAME_INFO*>(buffer.data());
        rename->ReplaceIfExists=FALSE;
        rename->RootDirectory=nullptr;
        rename->FileNameLength=bytes;
        memcpy(rename->FileName,path.c_str(),bytes);
        if(!SetFileInformationByHandle(temp,FileRenameInfo,rename,DWORD(buffer.size()))){
            auto err=GetLastError();
            finish(err==ERROR_FILE_EXISTS||err==ERROR_ALREADY_EXISTS?"exists":"write");
            return;
        }
        CloseHandle(temp);temp=INVALID_HANDLE_VALUE;
        finish();
    }
    void receive(const wstring& message){
        // Only a flat JSON envelope is supported. Bound the parser's depth
        // independently of WebView2's page origin check.
        if(message.empty()||message.size()>4*((chunk+2)/3)+1024||message[0]!=L'{'){
            if(id.type!=Json::Null)finish("invalid");
            return;
        }
        bool quoted=false;
        for(size_t i=1;i<message.size();++i){
            wchar_t c=message[i];
            if(quoted&&c==L'\\')++i;
            else if(c==L'"')quoted=!quoted;
            else if(!quoted&&(c==L'['||c==L'{'))return;
        }
        string raw=wideToUtf8(message);
        Json j;
        Json::Parser p{raw};
        if(!p.parseValue(j)||j.type!=Json::Object||p.pos!=raw.size())return;
        const auto& token=j["id"];
        if(!goodId(token))return;
        auto op=j["op"].asString();
        if(op=="begin"||op=="copy"){
            if(id.type!=Json::Null||choosing){reply(token,"busy");return;}
            auto type=j["type"].asString();
            auto bytes=j["bytes"].asNumber();
            if(op=="copy"){
                if(type!="pdf"){reply(token,"invalid");return;}
            }else if((type!="pdf"&&type!="png"&&type!="zip"&&type!="json")||
                     !(bytes>=1&&bytes<=2147483648.0&&bytes==floor(bytes))){reply(token,"invalid");return;}
            auto ext=L"."+utf8ToWide(type);
            const auto& suggested=j["name"].str;
            wstring suggestion=utf8ToWide(suggested);
            if(!validName(suggestion,ext)){reply(token,"path");return;}
            direct=op=="copy";
            id=token;expected=direct?initial.size():static_cast<uint64_t>(bytes);
            extension=ext;leaf=move(suggestion);
            // Modal UI must run outside WebMessageReceived.
            if(!PostMessageW(win,dialogMessage,++serial,0))finish("write");
            return;
        }
        if(id.type==Json::Null||token.dump()!=id.dump()){reply(token,"invalid");return;}
        if(op=="abort"){finish();return;}
        if(direct||temp==INVALID_HANDLE_VALUE){finish("invalid");return;}
        if(op=="data")append(j["data"].str);
        else if(op=="finish")commit();
        else finish("invalid");
    }
} output;
