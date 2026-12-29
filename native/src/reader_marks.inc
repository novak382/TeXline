// Editor notes are separate from PDFium's embedded PDF annotations. Only the
// existing per-user sidecar may be changed. Never write to PDF or TeX here.
namespace marks {
struct Mark { int page,id; double y; };
static vector<Mark> items;
static string rel,version,draftRel,draftVersion;
static wstring doc;
static Json deleted;
static bool valid=false;
static HWND field=nullptr,saveButton=nullptr,cancelButton=nullptr;
static WNDPROC original=nullptr;
static int noteId=0,anchorPage=0;
static double anchorX=0,anchorY=0;
static POINT at{};
static constexpr size_t limit=2*1024*1024;
static constexpr UINT adjustEditor=WM_APP+157;
static void restoreDraft();
static void problem();

// Match annotationManager.hashPath: for...of iterates code points while
// charCodeAt(0) contributes only the lead UTF-16 unit of a non-BMP character.
static string key(const wstring& path){
 int count=LCMapStringEx(LOCALE_NAME_INVARIANT,LCMAP_LOWERCASE,path.data(),int(path.size()),nullptr,0,nullptr,nullptr,0);
 if(!count)return {};
 wstring lower(count,0);
 if(!LCMapStringEx(LOCALE_NAME_INVARIANT,LCMAP_LOWERCASE,path.data(),int(path.size()),lower.data(),count,nullptr,nullptr,0))return {};
 uint32_t hash=2166136261u;
 for(size_t i=0;i<lower.size();++i){
  hash=(hash^lower[i])*16777619u;
  if(IS_HIGH_SURROGATE(lower[i])&&i+1<lower.size()&&IS_LOW_SURROGATE(lower[i+1]))++i;
 }
 char name[64];
 snprintf(name,sizeof(name),"research-annotations/ann_%x.json",unsigned(hash));
 return name;
}

static int idOf(const Json& a,const char* name="id"){
 double n=nArg(&a,name,0.);
 return n>=1&&n<=2147483646.&&floor(n)==n?int(n):0;
}
static bool read(Json& data,string& sha,bool draft=false){
 fs::path path;
 if(!resolveSafeStorePath(g_app.userDataDir,draft?draftRel:rel,path))return false;
 error_code ec;
 if(!fs::exists(path,ec)){
  if(ec)return false;
  data=Json::object();data["annotations"]=Json::array();data["nextId"]=1;data["draftText"]="";
  sha.clear();return true;
 }
 if(fs::file_size(path,ec)>limit||ec)return false;
 string body,err;
 if(!readFileUtf8(path.wstring(),body,err,nullptr,&sha)||sha.empty()||body.size()>limit)return false;
 // The sidecar is a compact flat object containing one array of objects.
 // Guard the recursive parser and only edit losslessly round-trippable data.
 bool quoted=false;int depth=0;
 for(size_t i=0;i<body.size();++i){
  char c=body[i];
  if(quoted&&c=='\\'){++i;continue;}
  if(c=='"')quoted=!quoted;
  if(quoted)continue;
  if((c=='{'||c=='[')&&++depth>3)return false;
  if((c=='}'||c==']')&&--depth<0)return false;
 }
 if(depth||quoted||!Json::parse(body,data))return false;
 if(draft)return data.type==Json::Object&&data.dump()==body;
 auto a=data.get("annotations");
 return a&&a->type==Json::Array&&a->arr.size()<=10000&&data.dump()==body;
}
static wstring inputText(){
 wstring text(GetWindowTextLengthW(field)+1,0);
 text.resize(GetWindowTextW(field,text.data(),int(text.size())));
 return text;
}
// A close, layout switch or reload must not commit a half-written comment.
// An uncommitted note and its base revision live separately from saved notes.
static bool storeDraft(bool discard){
 Json data=Json::object();
 if(discard&&draftVersion.empty())return true;
 if(!discard){
  if(!field||!SendMessageW(field,EM_GETMODIFY,0,0))return true;
  data["comment"]=wideToUtf8(inputText());data["id"]=noteId;data["base"]=version;
  data["page"]=anchorPage;data["xPt"]=anchorX;data["yPt"]=anchorY;
 }
 fs::path path;
 auto safe=[&]{return resolveSafeStorePath(g_app.userDataDir,draftRel,path);};
 if(!safe())return false;
 error_code ec;fs::create_directories(path.parent_path(),ec);
 if(ec||!safe())return false;
 string bytes=data.dump(),err;
 if(bytes.size()>limit||!writeFileUtf8Atomic(path.wstring(),bytes,err,false,
   draftVersion.empty(),nullptr,draftVersion,nullptr,safe))return false;
 draftVersion=sha256Hex(bytes);return true;
}
static void closeEditor(){
 auto f=field;field=nullptr;
 if(f)DestroyWindow(f);
 if(saveButton)DestroyWindow(saveButton);
 if(cancelButton)DestroyWindow(cancelButton);
 saveButton=cancelButton=nullptr;
}
static void clear(){
 if(field&&!storeDraft(false))problem();
 closeEditor();doc.clear();rel.clear();version.clear();
 draftRel.clear();draftVersion.clear();
 deleted={};items=vector<Mark>();valid=false;
}
static void indexNotes(const Json& data){
 items.clear();set<int> seen;
 for(const auto& a:data.get("annotations")->arr){
  int id=idOf(a),page=idOf(a,"page");
  auto y=a.get("yPt"),text=a.get("comment");
  if(!id||!page||!seen.insert(id).second||!y||y->type!=Json::Number||
     !isfinite(y->num)||!text||text->type!=Json::String||text->str.find('\0')!=string::npos){
   valid=false;continue;
  }
  items.push_back({page-1,id,y->num});
 }
 sort(items.begin(),items.end(),[](auto a,auto b){return a.page<b.page||(a.page==b.page&&a.y<b.y);});
}
static void open(){
 const bool changed=doc!=file.wstring();
 if(changed){
  clear();doc=file.wstring();rel=key(doc);
  draftRel="research-annotations/draft_"+sha256Hex(wideToUtf8(doc))+".json";
 }
 if(field)return; // A reload may not rebase a pending edit onto another version.
 Json data;string sha;
 valid=read(data,sha);items.clear();
 if(sha!=version)deleted={};
 version=sha;
 if(valid)indexNotes(data);
 if(changed&&valid)restoreDraft();
}
static bool persist(Json& data){
 fs::path path;
 auto safe=[&]{return resolveSafeStorePath(g_app.userDataDir,rel,path);};
 if(!valid||doc!=file.wstring()||!safe())return false;
 error_code ec;fs::create_directories(path.parent_path(),ec);
 if(ec||!safe())return false;
 auto bytes=data.dump();
 if(bytes.size()>limit)return false;
 string err,sha=sha256Hex(bytes);
 if(sha.empty()||!writeFileUtf8Atomic(path.wstring(),bytes,err,false,version.empty(),nullptr,version,nullptr,safe))return false;
 version=sha;indexNotes(data);
 InvalidateRect(win,nullptr,FALSE);return true;
}
static void problem(){
 if(!testing)MessageBoxW(win,word("app.unsavedChanges"),L"TeXline",MB_OK|MB_ICONWARNING);
}
static bool change(bool remove=false,bool undo=false){
 Json data;string sha;
 if(!valid||!read(data,sha)||sha!=version)return false;
 auto& list=data["annotations"].arr;
 if(undo){
  if(deleted.type!=Json::Object||list.size()>=10000)return false;
  list.push_back(deleted);
  if(!persist(data))return false;
  deleted={};return true;
 }
 auto it=find_if(list.begin(),list.end(),[](const auto& a){return idOf(a)==noteId;});
 if(noteId&&it==list.end())return false;
 if(remove){
  if(!noteId)return false;
  auto saved=*it;list.erase(it);
  if(!persist(data))return false;
  deleted=move(saved);return true;
 }
 if(!field)return false;
 wstring text=inputText();
 auto first=text.find_first_not_of(L" \t\r\n");
 if(first==wstring::npos){SetFocus(field);return false;}
 text=text.substr(first,text.find_last_not_of(L" \t\r\n")-first+1);
 auto utf=wideToUtf8(text);if(utf8ToWide(utf)!=text)return false;
 if(noteId){
  if(!SendMessageW(field,EM_GETMODIFY,0,0))return true;
  (*it)["comment"]=utf;
 }else{
  if(list.size()>=10000)return false;
  int next=max(1,idOf(data,"nextId"));
  for(auto& a:list)next=max(next,idOf(a)+1);
  if(next>=2147483646)return false;
  SYSTEMTIME now;GetSystemTime(&now);char iso[48];
  snprintf(iso,sizeof(iso),"%04u-%02u-%02uT%02u:%02u:%02u.%03uZ",
   now.wYear,now.wMonth,now.wDay,now.wHour,now.wMinute,now.wSecond,now.wMilliseconds);
  auto a=Json::object();a["id"]=next;a["page"]=anchorPage;a["xPt"]=anchorX;a["yPt"]=anchorY;
  a["wPt"]=0;a["hPt"]=0;a["sourceLine"]=0;a["sourceFile"]="";a["createdAt"]=iso;
  a["comment"]=utf;a["excerpt"]=wideToUtf8(word("annot.selectedRegion"));
  list.push_back(move(a));data["nextId"]=next+1;
 }
 return persist(data);
}
static void finish(bool save){
 if(save&&!IsWindowEnabled(saveButton))return;
 if(save&&!change()){problem();return;}
 if(!storeDraft(true))problem();
 closeEditor();SetFocus(win);
}
static LRESULT CALLBACK input(HWND h,UINT m,WPARAM w,LPARAM l){
 if(m==WM_KEYDOWN&&!(l&(1L<<30))){
  if(w==VK_ESCAPE){finish(false);return 0;}
  if(w==VK_RETURN&&GetKeyState(VK_CONTROL)<0){finish(true);return 0;}
 }
 return CallWindowProcW(original,h,m,w,l);
}
static void position(){
 if(!field)return;
 RECT bounds{};GetClientRect(win,&bounds);
 int w=max(1,min(px(312),int(bounds.right)-px(12))),ht=max(1,min(px(125),int(bounds.bottom)-px(48)));
 int x=clamp(int(at.x)-w/2,0,max(0,int(bounds.right)-w)),y=clamp(int(at.y),0,max(0,int(bounds.bottom)-ht-px(34)));
 MoveWindow(field,x,y,w,ht,TRUE);
 int bw=min(px(78),w/2);
 MoveWindow(saveButton,x+w-bw,y+ht,bw,px(30),TRUE);
 MoveWindow(cancelButton,x+w-2*bw,y+ht,bw,px(30),TRUE);
}
static void compose(POINT p,const Json* draft=nullptr){
 Json data;string sha;wstring text;
 if(draft)text=wArg(draft,"comment");
 else{
  if(!valid||!read(data,sha)||sha!=version){problem();open();return;}
  if(noteId)for(auto& a:data["annotations"].arr)if(idOf(a)==noteId){
   text=wArg(&a,"comment");anchorPage=idOf(a,"page");
   anchorX=nArg(&a,"xPt");anchorY=nArg(&a,"yPt");
  }
 }
 if(text.size()>65535){problem();return;}
 resetReaderInput();ShowWindow(edit,SW_HIDE);at=p;
 auto control=[](const wchar_t* cls,const wchar_t* label,DWORD style){
  HWND h=CreateWindowExW(0,cls,label,WS_CHILD|WS_VISIBLE|WS_TABSTOP|style,0,0,0,0,win,nullptr,g_app.hInstance,nullptr);
  SendMessageW(h,WM_SETFONT,(WPARAM)font,0);return h;
 };
 field=control(L"EDIT",text.c_str(),WS_BORDER|WS_VSCROLL|ES_MULTILINE|ES_AUTOVSCROLL|ES_WANTRETURN);
 saveButton=control(L"BUTTON",word("menuSave"),BS_PUSHBUTTON);
 cancelButton=control(L"BUTTON",word("timeline.cancel"),BS_PUSHBUTTON);
 if(!field||!saveButton||!cancelButton){closeEditor();return;}
 SendMessageW(field,EM_SETLIMITTEXT,65535,0);
 if(draft){
  SendMessageW(field,EM_SETMODIFY,TRUE,0);
  if(sArg(draft,"base")!=version){
   // A changed base permits recovery by copy only, never a stale write.
   SetWindowTextW(saveButton,word("annot.documentChanged"));EnableWindow(saveButton,FALSE);
   SendMessageW(field,EM_SETREADONLY,TRUE,0);
   SendMessageW(field,EM_SETMODIFY,FALSE,0);
  }
 }
 original=(WNDPROC)SetWindowLongPtrW(field,GWLP_WNDPROC,(LONG_PTR)input);
 position();if(!draft)SetFocus(field);
}
static void restoreDraft(){
 Json d;
 if(!read(d,draftVersion,true)||!d.get("comment"))return;
 noteId=idOf(d);anchorPage=idOf(d,"page");
 anchorX=nArg(&d,"xPt");anchorY=nArg(&d,"yPt");
 if(!isfinite(anchorX)||!isfinite(anchorY))return;
 compose({width/2,px(32)},&d);
}
template<typename Visitor>static void visible(Visitor visit){
 if(items.empty()||!readable())return;
 int first=pageAt(scrollY),last=min(pageAt(scrollY+height),first+31);
 auto it=lower_bound(items.begin(),items.end(),first,[](auto& a,int n){return a.page<n;});
 int prev=-1,bottom=0;
 for(;it!=items.end()&&it->page<=last;++it){
  int n=it->page;if(!cache.count(n))continue;
  auto b=box(n);int right=min(width,int(b.right))-px(4);
  int top=b.top+int(clamp(it->y/pages[n].h,0.,1.)*(b.bottom-b.top));
  top=min(top,int(b.bottom)-px(24));
  if(prev==n)top=max(top,bottom+px(2));
  prev=n;bottom=top+px(21);
  if(bottom<=0||top>=height||top>=b.bottom)continue;
  RECT r{right-px(20+int(to_string(it->id).size())*9),top,right,bottom};
  visit(it->id,r);
 }
}
static void paint(HDC dc){
 if(items.empty())return;
 int state=SaveDC(dc);
 SelectObject(dc,GetStockObject(DC_PEN));SetDCPenColor(dc,RGB(201,217,253));
 SelectObject(dc,GetStockObject(DC_BRUSH));SetDCBrushColor(dc,RGB(246,249,255));
 SetTextColor(dc,RGB(37,99,235));SetBkMode(dc,TRANSPARENT);
 visible([&](int id,RECT r){
  RoundRect(dc,r.left,r.top,r.right,r.bottom,px(16),px(16));
  DrawTextW(dc,(L"#"+to_wstring(id)).c_str(),-1,&r,DT_CENTER|DT_VCENTER|DT_SINGLELINE);
 });
 RestoreDC(dc,state);
}
static bool event(HWND h,UINT m,WPARAM w,LPARAM l){
 if(field){
  if(m==WM_COMMAND&&HIWORD(w)==BN_CLICKED&&((HWND)l==saveButton||(HWND)l==cancelButton)){
   finish((HWND)l==saveButton);return true;
  }
  if(m==WM_SIZE&&w!=SIZE_MINIMIZED)position();
  if(m==WM_DPICHANGED_AFTERPARENT||m==WM_DPICHANGED)PostMessageW(h,adjustEditor,0,0);
  if(m==adjustEditor){
   for(HWND control:{field,saveButton,cancelButton})SendMessageW(control,WM_SETFONT,(WPARAM)font,TRUE);
   position();return true;
  }
  if(m==WM_LBUTTONDOWN||m==WM_RBUTTONDOWN||m==WM_MBUTTONDOWN){SetFocus(field);return true;}
 }
 if(!readable()||pointCite||(m!=WM_LBUTTONDOWN&&m!=WM_RBUTTONDOWN))return false;
 POINT p{GET_X_LPARAM(l),GET_Y_LPARAM(l)};
 if(controls::at(p)!=controls::None)return false;
 int n=pageAt(scrollY+p.y);auto b=box(n);
 if(!PtInRect(&b,p)||!cache.count(n))return false;
 noteId=0;
 visible([&](int id,RECT r){if(PtInRect(&r,p))noteId=id;});
 if(m==WM_LBUTTONDOWN){
  if(!noteId)return false;
  compose(p);return true;
 }
 anchorPage=n+1;anchorX=(p.x-b.left)*pages[n].w/(b.right-b.left);
 anchorY=(p.y-b.top)*pages[n].h/(b.bottom-b.top);
 if((w&MK_CONTROL)&&!noteId){compose(p);return true;}
 auto menu=CreatePopupMenu();if(!menu)return false;
 AppendMenuW(menu,MF_STRING,1,word(noteId?"annot.delete":"annot.addNote"));
 if(deleted.type==Json::Object)AppendMenuW(menu,MF_STRING,2,word("pdfPane.undoDeleteAnnotation"));
 POINT screen=p;ClientToScreen(h,&screen);const auto gen=revision.load();
 int choice=TrackPopupMenu(menu,TPM_RETURNCMD|TPM_NONOTIFY|TPM_RIGHTBUTTON,screen.x,screen.y,0,h,nullptr);
 DestroyMenu(menu);
 if(gen!=revision.load()||win!=h)return true;
 if(choice==1&&!noteId)compose(p);
 else if((choice==1||choice==2)&&!change(choice==1,choice==2))problem();
 return true;
}
}
