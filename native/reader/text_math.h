// Included inside texline_pdf. One instance per live text page. The font handles
// are borrowed from PDFium and never kept after their page is closed.
class TextUnits {
 struct Slot {int group; unsigned code,unicode; int width,height; const wchar_t* sha;};
 struct Probe {unsigned unicode=0xfffd; float l=0,b=0,r=0,t=0;};
 H doc,text;
 map<pair<H,unsigned>,Probe> cache;

 static const Slot* reference(H font,unsigned code){
  if(pdf.Font_GetIsEmbedded(font)!=1)return nullptr;
  char name[64]={};
  auto n=pdf.Font_GetBaseFontName(font,name,sizeof(name));
  if(!n||n>sizeof(name)||name[n-1])return nullptr;
  string base(name,n-1);
  int group=base=="CMEX10"?0:base=="CMSY10"?1:base=="LMMathExtension10-Regular"?2:-1;
  if(group<0)return nullptr;
  static constexpr Slot slots[]={
#include "text_slots.h"
  };
  for(auto& slot:slots)if(slot.group==group&&slot.code==code)return &slot;
  return nullptr;
 }

 // Reproduce just this encoded glyph in a detached object. A PDF Encoding
 // Differences dictionary can change a slot even with the same embedded font.
 // FPDFFont_GetGlyphPath takes Unicode internally, so it cannot verify this.
 Probe verify(H font,unsigned code)const{
  auto s=reference(font,code);
  if(!s)return {};
  struct Temp {
   H obj,bmp=nullptr;
   ~Temp(){if(bmp)pdf.Bitmap_Destroy(bmp);if(obj)pdf.PageObj_Destroy(obj);}
  } temp{pdf.PageObj_CreateTextObj(doc,font,32.f)};
  Probe p;
  if(!temp.obj||!pdf.Text_SetCharcodes(temp.obj,&code,1)||
     !pdf.PageObj_GetBounds(temp.obj,&p.l,&p.b,&p.r,&p.t))return {};
  // Reject non-finite or outsized geometry before allocating any bitmap.
  if(!(p.l>=-128&&p.l<p.r&&p.r<=128&&p.b>=-128&&p.b<p.t&&p.t<=128))return {};
  H bmp=temp.bmp=pdf.TextObj_GetRenderedBitmap(doc,nullptr,temp.obj,1.f);
  if(!bmp||pdf.Bitmap_GetWidth(bmp)!=s->width||pdf.Bitmap_GetHeight(bmp)!=s->height||
     pdf.Bitmap_GetStride(bmp)!=s->width*4)return {};
  auto bytes=pdf.Bitmap_GetBuffer(bmp);
  if(!bytes||digest(bytes,s->width*s->height*4)!=s->sha)return {};
  p.unicode=s->unicode;
  return p;
 }

 // A zero return has no map-error flag. Check the actual painted bounds for
 // every candidate, including zero, against the proposed slot at its origin.
 bool sameBox(const Probe& p,int i)const{
  float matrix[6]={};
  double x,y,l,r,b,t;
  if(!pdf.Text_GetMatrix(text,i,matrix)||matrix[1]!=0||matrix[2]!=0||
     !pdf.Text_GetCharOrigin(text,i,&x,&y)||!pdf.Text_GetCharBox(text,i,&l,&r,&b,&t))return false;
  double size=pdf.Text_GetFontSize(text,i);
  double sx=size*matrix[0]/32,sy=size*matrix[3]/32;
  if(!(sx>0&&sy>0&&isfinite(sx)&&isfinite(sy)))return false;
  return abs((l-x)/sx-p.l)<.02&&abs((r-x)/sx-p.r)<.02&&
         abs((b-y)/sy-p.b)<.02&&abs((t-y)/sy-p.t)<.02;
 }

public:
 TextUnits(H d,H t):doc(d),text(t){}
 unsigned operator()(int i){
  unsigned c=pdf.Text_GetUnicode(text,i);
  int error=pdf.Text_HasUnicodeMapError(text,i);
  if(!error&&c&&c<=0x10ffff)return c;
  // PDFium's kNotUnicode contains the original code, not a Unicode fallback.
  // Never guess for API failures, generated positions or explicit U+FFFD.
  if(!doc||c>=128||error!=(c?1:0)||pdf.Text_IsGenerated(text,i)!=0)return 0xfffd;
  H obj=pdf.Text_GetTextObject(text,i);
  H font=obj?pdf.TextObj_GetFont(obj):nullptr;
  if(!font)return 0xfffd;
  auto key=make_pair(font,c);
  auto it=cache.find(key);
  if(it==cache.end()){
   if(cache.size()>=512)return 0xfffd;
   it=cache.emplace(key,verify(font,c)).first;
  }
  auto& p=it->second;
  return p.unicode!=0xfffd&&sameBox(p,i)?p.unicode:0xfffd;
 }
};
