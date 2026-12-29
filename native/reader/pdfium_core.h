#pragma once
#include <map>
#include <cmath>
namespace texline_pdf {
using namespace std;
namespace fs=std::filesystem;
using H=void*;
using U=unsigned long;
struct FileAccess { U size; int (*read)(H,U,unsigned char*,U); H data; };
struct Pause {int version; int (*stop)(Pause*); H data;};
struct RectF {float left,top,right,bottom;};
#define API(X) \
 X(H,LoadMemDocument64,const void*,size_t,const char*) X(int,Page_GetRotation,H) X(int,GetPageBoundingBox,H,RectF*) \
 X(int,Text_GetLooseCharBox,H,int,RectF*) X(int,Text_HasUnicodeMapError,H,int) \
 X(int,Text_IsGenerated,H,int) X(H,Text_GetTextObject,H,int) X(H,TextObj_GetFont,H) \
 X(int,Text_GetMatrix,H,int,float*) X(double,Text_GetFontSize,H,int) X(int,Text_GetCharOrigin,H,int,double*,double*) \
 X(int,Font_GetIsEmbedded,H) X(size_t,Font_GetBaseFontName,H,char*,size_t) \
 X(H,PageObj_CreateTextObj,H,H,float) X(void,PageObj_Destroy,H) X(int,Text_SetCharcodes,H,const unsigned*,size_t) \
 X(int,PageObj_GetBounds,H,float*,float*,float*,float*) X(H,TextObj_GetRenderedBitmap,H,H,H,float) \
 X(int,Bitmap_GetWidth,H) X(int,Bitmap_GetHeight,H) X(int,Bitmap_GetStride,H) X(H,Bitmap_GetBuffer,H) \
 X(int,Link_Enumerate,H,int*,H*) X(int,Link_GetAnnotRect,H,RectF*) X(H,Link_GetDest,H,H) X(H,Link_GetAction,H) \
 X(U,Action_GetType,H) X(H,Action_GetDest,H,H) X(U,Action_GetURIPath,H,H,void*,U) \
 X(U,Dest_GetView,H,unsigned long*,float*) X(int,Dest_GetLocationInPage,H,int*,int*,int*,float*,float*,float*) \
 X(unsigned,CountNamedDests,H) X(H,GetNamedDest,H,int,void*,long*) \
 X(void,InitLibrary) X(void,DestroyLibrary) X(H,LoadCustomDocument,FileAccess*,const char*) X(void,CloseDocument,H) \
 X(int,GetPageCount,H) X(int,GetPageSizeByIndex,H,int,double*,double*) X(H,LoadPage,H,int) X(void,ClosePage,H) \
 X(H,Bitmap_CreateEx,int,int,int,H,int) X(void,Bitmap_Destroy,H) X(int,RenderPageBitmap_Start,H,H,int,int,int,int,int,int,Pause*) \
 X(int,RenderPage_Continue,H,Pause*) X(void,RenderPage_Close,H) X(int,PageToDevice,H,int,int,int,int,int,double,double,int*,int*) \
 X(H,Text_LoadPage,H) X(void,Text_ClosePage,H) X(int,Text_CountChars,H) X(unsigned,Text_GetUnicode,H,int) \
 X(int,Text_GetCharBox,H,int,double*,double*,double*,double*) X(H,Text_FindStart,H,const unsigned short*,U,int) \
 X(int,Text_FindNext,H) X(int,Text_FindPrev,H) X(int,Text_GetSchResultIndex,H) X(int,Text_GetSchCount,H) X(void,Text_FindClose,H) \
 X(H,Bookmark_GetFirstChild,H,H) X(H,Bookmark_GetNextSibling,H,H) X(U,Bookmark_GetTitle,H,H,U) X(H,Bookmark_GetDest,H,H) X(int,Dest_GetDestPageIndex,H,H)
struct Pdf {
#define DECL(t,n,...) t (*n)(__VA_ARGS__)=nullptr;
 API(DECL)
 bool load(HMODULE m) {
#define LINK(t,n,...) n=reinterpret_cast<decltype(n)>(GetProcAddress(m,"FPDF" #n)); if(!n)n=reinterpret_cast<decltype(n)>(GetProcAddress(m,"FPDF_" #n)); if(!n)return false;
 API(LINK)
 return true;
 }
} pdf;
#undef API
static wstring digest(const void* data,ULONG n){
 unsigned char out[32]; wchar_t hex[65]={};
 if(BCryptHash(BCRYPT_SHA256_ALG_HANDLE,nullptr,0,(PUCHAR)data,n,out,32))return {};
 for(int i=0;i<32;i++)swprintf(hex+2*i,3,L"%02x",out[i]);
 return hex;
}
static HMODULE library(const fs::path& path){
 HANDLE f=CreateFileW(path.c_str(),GENERIC_READ,FILE_SHARE_READ,nullptr,OPEN_EXISTING,0,nullptr);
 if(f==INVALID_HANDLE_VALUE)return nullptr;
 HMODULE m=nullptr;
 LARGE_INTEGER len{};
 if(GetFileSizeEx(f,&len)&&len.QuadPart==8082944){
  auto map=CreateFileMappingW(f,nullptr,PAGE_READONLY,0,0,nullptr);
  if(map){auto p=MapViewOfFile(map,FILE_MAP_READ,0,0,0);
   if(p){if(digest(p,len.LowPart)==L"8ce04d95762c702e1ca4ad22dc32cb3fbc196db80d77dfc9b5682059cb127eaa")
      m=LoadLibraryExW(path.c_str(),nullptr,LOAD_LIBRARY_SEARCH_SYSTEM32|LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR);
    UnmapViewOfFile(p);}CloseHandle(map);}
 }CloseHandle(f);return m;
}
struct ScopedPage {
 H page=nullptr,text=nullptr;
 ScopedPage(H d,int n){page=pdf.LoadPage(d,n);}
 H load(){return text=pdf.Text_LoadPage(page);}
 ~ScopedPage(){if(text)pdf.Text_ClosePage(text);if(page)pdf.ClosePage(page);}
};

// A PDFium character index can be a scalar or one half of a UTF-16 pair.
// Preserve the original indices for geometry and never publish lone surrogates.
static bool highUnit(unsigned c){return c>=0xd800&&c<=0xdbff;}
static bool lowUnit(unsigned c){return c>=0xdc00&&c<=0xdfff;}
static unsigned textUnit(H t,int i){
 unsigned c=pdf.Text_GetUnicode(t,i);
 return c&&c<=0x10ffff&&!pdf.Text_HasUnicodeMapError(t,i)?c:0xfffd;
}
#include "text_math.h"
template<class Read,class Emit>
static bool readTextRange(int count,int first,int last,Read read,Emit emit){
 first=max(0,first);last=min(count-1,last);
 if(first>last)return true;
 if(first>0&&lowUnit(read(first))&&highUnit(read(first-1)))--first;
 for(int i=first;i<=last;i++){
  unsigned c=read(i);
  if(highUnit(c)&&i+1<count&&lowUnit(read(i+1))){
   if(!emit(wchar_t(c),i)||!emit(wchar_t(read(i+1)),i+1))return false;
   ++i;
  }else if(c>65535&&c<=0x10ffff){
   c-=65536;
   if(!emit(wchar_t(0xd800+(c>>10)),i)||!emit(wchar_t(0xdc00+(c&1023)),i))return false;
  }else if(!emit(wchar_t(!c||c>65535||highUnit(c)||lowUnit(c)?0xfffd:c),i))return false;
 }
 return true;
}

static bool raster(H page,void* pixels,int w,int h,int x,int y,int fullW,int fullH,Pause& pause){
 if(pause.stop(&pause))return false;
 H bmp=pdf.Bitmap_CreateEx(w,h,4,pixels,w*4);if(!bmp)return false;
 int state=pdf.RenderPageBitmap_Start(bmp,page,x,y,fullW,fullH,0,1|0x200,&pause);
 while(state==1&&!pause.stop(&pause))state=pdf.RenderPage_Continue(page,&pause);
 pdf.RenderPage_Close(page);pdf.Bitmap_Destroy(bmp);
 return state==2&&!pause.stop(&pause);
}
}
