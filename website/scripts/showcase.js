// The four recordings share one 960 x 540 stage. Only the selected scene exists.
function createShowcase(svg, scene, lang) {
  const L = (zh,en) => lang === 'zh' ? zh : en;
  const white = 'var(--demo-sheet)', chrome = 'var(--demo-chrome)', ink = 'var(--demo-ink)';
  const muted = 'var(--demo-muted)', line = 'var(--demo-edge)', blue = 'var(--demo-blue)';
  const repeat = (n, fn) => Array.from({length:n},(_,i)=>fn(i)).join('');
  const group = (x,y,body,scale=1) => '<g transform="translate('+x+' '+y+') scale('+scale+')">'+body+'</g>';
  const rect = (x,y,w,h,c=white,r=0,s='none') =>
    '<rect x="'+x+'" y="'+y+'" width="'+w+'" height="'+h+'" rx="'+r+'" fill="'+c+'" stroke="'+s+'"/>';
  const circle = (x,y,r,c) => '<circle cx="'+x+'" cy="'+y+'" r="'+r+'" fill="'+c+'"/>';
  const path = (d,c,w=1) => '<path d="'+d+'" stroke="'+c+'" stroke-width="'+w+'" fill="none"/>';
  const text = (x,y,str,size=10,c=ink,weight=400,font='inherit',anchor='start') =>
    '<text xml:space="preserve" x="'+x+'" y="'+y+'" fill="'+c+'" font-size="'+size+'" font-weight="'+weight+'" font-family="'+font+'" text-anchor="'+anchor+'">'+str+'</text>';
  const center = (x,y,str,size,c,weight,font) => text(x,y,str,size,c,weight,font,'middle');
  const serif = 'Cambria,Georgia,serif', mono = 'Consolas,monospace';
  const panel = (x,y,w,h,c=white,r=11) =>
    repeat(5,i=>rect(x-i*2,y-i+3,w+4*i,h+3*i,'#0f1f3906',r+i*2))+rect(x,y,w,h,c,r,line);
  const crystal=(w,h,r)=>panel(0,0,w,h,'url(#layout-glass)',r)+
      rect(.65,.65,w-1.3,h-1.3,'none',r-.65,'url(#layout-rim)')+
      path('M'+r+' 2H'+(w-r),'#ffffff85',1.1);
  const btn = (x,y,w,title,on=false) => rect(x,y,w,21,on?ink:white,5,line)+center(x+w/2,y+14,title,9,on?white:ink,500);
  const tracks = [];
  // Each track uses the same clock, in seconds from the start of the clip.
  function layer(body, start, end, lift=6) {
    const id = 'demo-layer-'+tracks.length;
    const frame = (time,opacity) => ({time,opacity, transform:'translateY('+((1-opacity)*lift)+'px)'});
    const frames = start ? [frame(start,0),frame(start+.23,1)] : [frame(0,1)];
    if (end) frames.push(frame(end,1),frame(end+.19,0));
    tracks.push({id,frames});
    return '<g id="'+id+'">'+body+'</g>';
  }
  function cursor(points) {
    tracks.push({id:'demo-pointer',frames:points.map(([time,x,y,a=1])=>({
      time,opacity:a,transform:'translate('+x+'px,'+y+'px)',easing:'cubic-bezier(.35,0,.25,1)'
    }))});
    return '<g id="demo-pointer"><path d="M0 0L1 16 5 12 9 19 12 17 8 10 14 10Z" fill="#101114" stroke="white" stroke-width="1.1"/></g>';
  }
  function bar(w,name,pdf=false) {
    return rect(0,0,w,31,chrome,8)+path('M0 31H'+w,line)+
      (pdf ? text(13,20,L('←  源码     查看  ﹀','←  Source     View  ﹀'),10) :
        rect(11,11,10,9,'none',1,ink)+path('M15 11v9 M34 11h5l3 3v6h-8z M39 11v3h3',ink))+
      text(pdf?w/2:49,20,name,10,ink,500)+
      (pdf?'':rect(w-133,5,24,21,white,10,line)+text(w-125,19,'▸',12)+text(w-103,20,'◫',13))+
      text(w-82,20,'⋯     −     □     ×',10)+path('M'+(pdf?w-103:152)+' 18l4 4',muted,1.25)+
      '<circle cx="'+(pdf?w-106:149)+'" cy="15" r="4" fill="none" stroke="'+muted+'"/>';
  }
  function editor(x,y,w,h,name,body,pdf=false) {
    return group(x,y,panel(0,0,w,h,chrome,9)+bar(w,name,pdf)+body+
      (pdf?'':text(12,h-5,L('就绪','Ready'),9,muted)+text(w-106,h-5,L('AI     自动     行 28 / 36','AI    Auto    Ln 28 / 36'),9,muted)));
  }
  function code(lines,w,h,start=20,size=11,active=5) {
    const dy=size*1.67;
    return '<svg width="'+w+'" height="'+h+'" overflow="hidden">'+rect(0,0,w,h,white,8)+
      rect(18,active*dy+size*1.25,10,1.25,'var(--accent-cool)')+
      lines.map((s,i)=>text(17,dy*i+size*1.28,start+i,size*.83,i===active?ink:muted,i===active?600:400,mono,'end')+
        text(32,dy*i+size*1.28,s.replace(/&/g,'&amp;').replace(/\\[a-z]+/gi,m=>'<tspan fill="'+(/begin|end/.test(m)?'var(--demo-teal)':blue)+'">'+m+'</tspan>'),size,ink,400,mono)).join('')+
      rect(w-4,30,3,h*.47,line,2)+'</svg>';
  }
  function tools(x,y,zoom) {
    return group(x,y,crystal(210,27,14)+center(105,18,'‹     1  /  1     ›     −     '+zoom+'%     +     '+L('已同步','Synced'),9));
  }
  const paperInk='#202229';
  const formula='det(I − uB) = (1 − u²)ᵐ⁻ⁿ det(I − uA + u²(D − I))';
  const spectral = [
    '\\end{align}', '$m = \\frac{1}{2}\\sum_{i=1}^n d_i$',
    L('在自定义内积 $\\ip{u}{v}$ 与谱集','For the inner product $\\ip{u}{v}$'),
    L('$\\Spec(B)$ 下，原始 TeX 排印字体','$\\Spec(B)$ denotes the spectrum.'),
    '', '\\section{'+L('谱间隙估计与主要定理','Spectral gap estimates')+'}',
    '\\begin{theorem}\\label{thm:spectral}',
    L('设 $\\lambda_2(B)$ 为非回溯矩阵的','Let $\\lambda_2(B)$ denote the'),
    L('次大特征值，结合公式~\\eqref{eq:ihara}','second eigenvalue. By~\\eqref{eq:ihara}'),
    L('与标准收敛分析，在大样本极限下','and the convergence analysis,'),
    '\\begin{align}\\label{eq:bound}', '|\\lambda_2(B)| \\le \\sqrt{\\rho(B)}',
    '+ o_{\\mathbb{P}}(1), \\quad \\norm{v}=1.',
    '\\end{align}', '\\end{theorem}', '',
    L('在稀疏随机块模型中，非回溯算子的','In sparse stochastic block models,'),
    L('实特征值落在半径 $\\sqrt{\\rho(B)}$','the non-backtracking spectrum lies'),
    L('的圆盘之外，因此直接提取对应特征','outside the spectral bulk.')];
  function paper(diff=false) {
    const title=L('谱图拉普拉斯算子与非回溯算子的谱间隙分析','Spectral gaps of non-backtracking operators');
    const heading=L('问题设定与核心恒等式','Setting and main identity');
    const body=L('考虑具有邻接矩阵 A 与度矩阵 D 的稀疏随机图，定义归一化拉普拉斯算子 L，','Let A and D be the adjacency and degree matrices of a sparse random graph.');
    const sub=L('其非回溯矩阵 B 满足经典 Ihara–Bass 恒等式，进一步考察谱分布的收敛性质','The non-backtracking matrix B satisfies the classical Ihara–Bass identity.');
    const paragraphs = [
      [body,sub],
      [L('式中 m 与 n 分别表示边数与顶点数，I 为相应维数的单位矩阵','Here m and n count edges and vertices, and I denotes the identity.'),
       L('以下记 ρ(B) 为矩阵 B 的谱半径，并按模排列其特征值','Write ρ(B) for the spectral radius and order eigenvalues by modulus.')],
      [L('定理 1   在本文模型假设下，令 v 表示对应于第二特征值的单位特征向量','Theorem 1. Under the model assumptions, let v be a unit eigenvector'),
       L('结合恒等式 (1) 与集中估计，得到如下界','associated with the second eigenvalue. Combining the estimates gives')],
      [L('证明   对式 (1) 的两端进行比较，并将谱分解代入相应的二次型','Proof. Compare both sides of (1) and use the spectral decomposition.'),
       L('再由上述误差界控制余项','The preceding bound controls the remainder.')]
    ];
    const paragraph = (y,index=0)=>paragraphs[index].map((s,j)=>text(36,y+j*12,s,7,paperInk,400,serif)).join('');
    return rect(0,0,370,330,'white',4,'#d9dce2')+center(185,70,title,10,paperInk,500,serif)+
      center(185,90,L('TeXline 学术排版示例','TeXline Research'),8,paperInk,400,serif)+
      center(185,117,'1     '+heading,9,paperInk,600,serif)+paragraph(135)+center(185,164,formula+'             (1)',8,paperInk,400,serif)+
      paragraph(181,1)+center(185,220,'2     '+L('谱间隙估计与主要定理','Spectral gap estimates'),9,paperInk,600,serif)+
      paragraph(239,2)+center(185,270,'|λ₂(B)| ≤ √ρ(B) + oₚ(1),       ‖v‖ = 1.             (2)',9,paperInk,400,serif)+paragraph(290,3)+
      (diff?rect(1,1,368,325,'white',3)+center(185,47,L('收敛性与误差估计','Convergence and error estimates'),13,paperInk,600,serif)+
        repeat(6,i=>text(32,70+i*39,i%2?sub:body,8,'#c03e49',400,serif)+text(33,80+i*39,i%2?body:sub,8,'#255ed6',400,serif)+
        path('M35 '+(67+i*39)+'h'+(145+i*15),'#bb4246',.55)):'');
  }
  function spread(diff=false) {
    return editor(30,76,475,388,'spectral_'+lang+'.tex',group(0,32,code(spectral,475,338,22,11,7)))+
      editor(517,76,413,388,'spec…',group(17,51,paper())+(diff?layer(group(17,51,paper(true)),3.08):'')+tools(101,343,79),true);
  }
  // Logical line numbers stay fixed when the editor reflows into a separate window.
  function layoutSource(split) {
    const cn=lang==='zh';
    const rows=cn ? [
      [22,'\\det\\!\\bigl(I - u A + u^2 (D - I)\\bigr),'],
      [23,'\\end{align}'],
      [24,'其中 $m = \\frac{1}{2}\\sum_{i=1}^n d_i$ 表示无向边数。在自定义内积 $\\ip{u}{v}$ 与谱集 $\\Spec(B)$ 下，\\kaishu 楷体注释与\\heiti 黑体强调\\songti 严守原始 TeX 排印字体。'],
      [25,''],[26,'\\section{谱间隙估计与主要定理}'],
      [27,'\\begin{theorem}[谱半径界]\\label{thm:spectral}'],
      [28,'设 $\\lambda_2(B)$ 为非回溯矩阵的第二大特征值，结合公式~\\eqref{eq:ihara} 与标准收敛分析，在大样本极限下有'],
      [29,'\\begin{align}\\label{eq:bound}'],
      [30,'|\\lambda_2(B)| \\le \\sqrt{\\rho(B)} + o_{\\mathbb{P}}(1), \\qquad \\norm{v} = 1.'],
      [31,'\\end{align}'],[32,'\\end{theorem}'],[33,''],
      [34,'在稀疏随机块模型中，非回溯算子的实特征值落在半径 $\\sqrt{\\rho(B)}$ 的圆盘之外，因此直接提取对应特征向量即可接近信息论检测阈值。'],
      [35,'\\end{document}']
    ] : [
      [24,'the inner product $\\ip{u}{v}$ and spectrum $\\Spec(B)$, the operator isolates informative signal directions cleanly from high-degree hubs.'],
      [25,''],[26,'\\section{Spectral Radius Bound}'],
      [27,'\\begin{theorem}[Bulk Spectral Bound]\\label{thm:spectral}'],
      [28,'Let $\\lambda_2(B)$ denote the second-largest eigenvalue of the non-backtracking matrix. Combining~\\eqref{eq:ihara} with concentration bounds yields, in the large-graph limit,'],
      [29,'\\begin{align}\\label{eq:bound}'],
      [30,'|\\lambda_2(B)| \\le \\sqrt{\\rho(B)} + o_{\\mathbb{P}}(1), \\qquad \\norm{v} = 1.'],
      [31,'\\end{align}'],[32,'\\end{theorem}'],[33,''],
      [34,'In sparse stochastic block models, real informative eigenvalues of $B$ escape outside the bulk disk of radius $\\sqrt{\\rho(B)}$, enabling spectral recovery down to the information-theoretic threshold.'],
      [35,'\\end{document}']
    ];
    const w=split?475:388, h=split?337:413;
    const x=split?35:40, size=split?10.65:12.25, dy=split?17.95:20.3;
    const spans=s=>s.replace(/\\(?:begin|end)\{[a-z]+\}|\\[a-zA-Z]+|[$]|[{}]|\d+/g,token=>{
      const c=/^\\(begin|end)/.test(token)?'var(--demo-teal)':/[{}]/.test(token)?muted:
        /^\\(?:label|eqref|section)$/.test(token)?'var(--demo-command)':blue;
      return '<tspan fill="'+c+'">'+token+'</tspan>';
    });
    // Match the wrap points in the two recorded editor widths.
    const breaks = split ? {
      'zh24':['$\\ip','\\songti'], 'zh28':['结合公式'], 'en28':['non-backtracking','concentration'],
      'zh30':['\\norm'], 'en30':['\\norm']
    } : {
      'zh24':['向边数','$\\Spec','\\songti'],
      'zh28':['合公式','极限下有'],
      'en27':['Bound]'], 'en28':['largest','matrix.','concentration','graph limit'],
      'zh30':['o_{'], 'en30':['o_{']
    };
    const lines=rows.map(([n,s])=>{
      const wrap = breaks[lang+n];
      if (wrap) {
        const parts=[];
        let offset=0;
        for (const token of wrap) {
          const pos=s.indexOf(token,offset);
          if(pos<0) continue;
          parts.push(s.slice(offset,pos).trimEnd());
          offset=pos;
        }
        parts.push(s.slice(offset).trimStart());
        return {n,parts};
      }
      const parts=[''];
      let used=0;
      // Geist Mono advances 0.6 em; each CJK glyph occupies one em.
      for (const word of s.match(/\\[a-zA-Z]+|[a-zA-Z]+|./gu)||[]) {
        const advance=(word.codePointAt(0)>255?1:.6)*size*word.length;
        if (used+advance>w-x-7) {parts.push('');used=0}
        if (!used && word===' ') continue;
        parts[parts.length-1]+=word;
        used+=advance;
      }
      return {n,parts};
    });
    const before=lines.filter(row=>row.n<28).reduce((k,row)=>k+row.parts.length,0);
    let y=(split?(cn?147:97):(cn?190:169))-before*dy;
    let body='';
    for (const {n,parts} of lines) {
      const active=n===28;
      body+=text(x-20,y,n,size*.83,active?ink:muted,active?600:400,'var(--font-mono)','end');
      if(active) body+=rect(x-19,y-1,14,1.75,'var(--accent-cool)');
      for(const part of parts) {
        body+=text(x,y,spans(part),size,ink,400,'var(--font-mono)');
        y+=dy;
      }
    }
    return '<svg width="'+w+'" height="'+h+'" overflow="hidden">'+rect(0,0,w,h,white,9)+body+
      rect(w-4,split?161:127,2.5,split?124:205,line,1)+'</svg>';
  }
  function workspace() {
    const cn=lang==='zh';
    const paperFile=cn?'assets/layout-zh.svg':'assets/layout-en.svg';
    const filename='spectral_'+lang+'.tex';
    // One vector page, also used for the theorem peek and magnifier.
    const defs='<defs><image id="layout-page" width="382" height="410" href="'+paperFile+'"/>'+
      '<clipPath id="layout-lens">'+rect(0,0,188,134,'white',14)+'</clipPath></defs>';
    const crop=(w,h,x,y,k=1)=>'<svg width="'+w+'" height="'+h+'" viewBox="'+
      [x,y,w/k,h/k].join(' ')+'" overflow="hidden">'+rect(0,0,382,410,'white')+'<use href="#layout-page"/></svg>';
    function search(x,y,c=muted) {
      return group(x,y,'<circle r="4" stroke="'+c+'" fill="none" stroke-width="1.25"/>'+path('M3 3l4 4',c,1.25));
    }
    const sheetIcon=path('M0 0h5l3 3v7H0Z M5 0v3h3',ink,1.1);
    function toolbar(w,split) {
      return group(0,split?16:19,
        rect(16,-5,11,10,'none',1,muted)+path('M21 -5v10',muted)+group(45,-5,sheetIcon)+
        text(62,4,filename,10.5,ink,500)+path('M151 -1l3 3 3-3 M168 -7v14',muted)+
        text(179,4,L('全文','Full')+'  ﹀',10)+search(237,0)+
        group(w-183,0,panel(0,-12,28,24,white,12)+text(10,4,'▸',13)+rect(33,-12,24,24,white,6)+
          rect(39,-5,11,10,'none',1.5,ink)+path('M44 -5v10',ink)+text(65,4,'⋯',12)+
          path('M83 -7v14m11-7h8m22-3h5v6h-5zM153 -3l6 6m0-6l-6 6',muted)));
    }
    function status(w,h) {
      return text(11,h-7,L('就绪','Ready'),9.5,muted)+
        text(w-141,h-7,L('AI     │    自动    │   行 28 / 36','AI    │    Auto    │   Ln 28 / 36'),9.5,muted);
    }
    const pdfBar=group(549,438,crystal(259,32,16)+
      text(14,20,'‹',14,muted)+text(47,20,'1  /  1',10)+text(88,20,'›',14,muted)+
      path('M106 9v14 M154 9v14',line)+text(120,20,'70%',10)+search(169,15)+
      layer(circle(193,16,12,'#2563eb19'),3.95)+search(193,15)+path('M191 15h4 M193 13v4',blue)+
      group(214,11,sheetIcon)+text(236,20,'⋯',12));
    const joined=panel(79,31,802,478,chrome,10)+group(79,31,toolbar(802,false)+status(802,478))+
      rect(88,70,388,413,white,12,line)+group(88,70,layoutSource(false))+
      rect(485,70,387,413,'white',11,line)+group(485,70,crop(382,407,0,0))+
      rect(867,77,3,301,'#d9dee4',2)+pdfBar+
      (cn?'':group(756,79,crystal(106,24,12)+center(53,15,'Updated · Typeset',9,'#2563eb',500)));
    const px=cn?225:313;
    const pop=group(px,181,crystal(340,87,15)+text(11,21,L('公式','Equation')+' · eq:ihara',10.5,ink,600)+
      btn(290,8,40,L('转到','Go to'))+rect(10,32,320,48,'white',10,line)+
      group(17,40,crop(305,24,94,cn?162:166,1.57))+rect(22,64,294,3,'#d8dce1',2));
    const peek=group(88,333,crystal(388,150,10)+path('M0 30H388',line)+
      text(11,20,L('查阅 · 定理 (谱半径界) · thm:spectral','Ref · Theorem (Bulk Spectral Bound) · thm:sp…'),10,ink,500)+
      rect(cn?194:257,8,29,16,line,4)+text(cn?199:262,19,'PDF',9)+
      text(cn?290:292,20,L('转到源码','Source'),10)+text(350,20,L('关闭','Close'),10)+
      rect(12,39,352,cn?91:81,'white',8,line)+group(20,47,crop(336,cn?76:63,23,cn?207:208)));
    const separate=group(30,76,panel(0,0,475,388,chrome,9)+toolbar(475,true)+
      group(0,33,layoutSource(true))+status(475,388))+
      group(517,76,panel(0,0,413,388,chrome,9)+text(14,20,L('←  源码     ‹      查看  ﹀','←  Source     ‹     View  ﹀'),10)+
        search(154,16)+text(191,20,'spec…',10,ink,600)+rect(284,6,22,21,'#2563eb18',5)+search(295,15,blue)+
        text(313,20,'⋯     −      □      ×',10)+path('M0 33h413',line)+rect(17,51,374,332,'white',4,line)+
        group(18,52,crop(372,330,4,0))+path('M21 66V55h6',muted,1.5)+rect(408,35,3,343,line,2)+tools(92,344,79));
    const lens=group(627,cn?164:168,panel(0,0,188,134,'white',14)+
      '<g clip-path="url(#layout-lens)">'+crop(188,134,160,cn?152.2:156.2,2.5)+'</g>'+
      rect(.75,.75,186.5,132.5,'none',14,'url(#layout-rim)')+path('M89 67h10M94 62v10','#80adff',.8)+rect(156,117,26,13,'#141923d8',3)+text(160,126,'2.5×',8,'white',600));
    const refX=cn?232:321;
    return defs+layer(joined,0,5.84,0)+layer(pop,1.94,3.86)+layer(peek,3.99,5.78,3)+
      layer(separate,5.84,0,0)+layer(lens,6.11,0,3)+
      cursor([[0,refX-65,300,0],[1.36,refX-65,300,0],[1.89,refX,276],[3.67,refX,276],[3.97,refX,276,0]]);
  }
  function sync() {
    const old=L('定义归一化拉普拉斯算子 L，其非回溯矩阵 B 满足恒等式','The matrix B satisfies the following identity.');
    const edit=L('定义归一化拉普拉斯算子 L，其非回溯矩阵 B 满足经典 Ihara–Bass 恒等式','The matrix B satisfies the classical Ihara–Bass identity.');
    const merge=panel(44,120,446,325,chrome,15)+text(56,141,L('合并更改','Merge changes')+' · spectral_'+lang+'.tex    +2 / −2',10,ink,600)+
      btn(314,127,83,L('全部采用外部','Use incoming'))+btn(403,127,76,L('全部保留本地','Keep local'))+
      rect(56,164,418,199,white,9,line)+text(67,184,L('改动 #1 · 第 20 行','Change #1 · Line 20')+'   (−1 / +1)',10)+
      btn(311,170,70,L('采用外部','Incoming'))+text(388,184,L('保留本地    保留双方','Local    Both'),9)+
      text(75,221,'\\section{'+L('问题设定与核心恒等式','Setting and main identity')+'}',10,muted,400,mono)+
      rect(57,227,416,44,'#df715414')+text(66,244,'−    '+old,10,'#b77569')+path('M84 241H383','#bc8177')+
      text(84,260,'$L = I - D^{-1/2} A D^{-1/2}$',10,'#b77569',400,mono)+
      rect(57,271,416,45,'#21966318')+text(66,289,'+    '+edit,10,'var(--demo-teal)')+
      text(84,306,'$L = I - D^{-1/2} A D^{-1/2}$',10,'var(--demo-teal)',400,mono)+
      text(81,332,'\\begin{align}\\label{eq:ihara}',10,muted,400,mono)+text(81,347,formula,10,muted,400,serif)+
      rect(56,373,418,34,white,9,line)+text(67,394,L('改动 #2 · 第 30 行','Change #2 · Line 30')+'   (−1 / +1)')+
      btn(371,417,41,L('关闭','Close'))+btn(417,417,62,L('应用合并','Merge'),true);
    const note=group(616,291,crystal(278,130,13))+text(630,313,L('添加批注','Add comment'),10,ink,600)+rect(627,323,256,60,white,5)+
      text(638,345,L('请核对公式 (1) 中的指数','Check the exponent in (1).'),11)+btn(792,391,43,L('关闭','Close'))+btn(840,391,43,L('保存','Save'),true);
    return spread(true)+layer(merge,.84,2.98)+layer(note,5.97)+
      cursor([[0,148,214,0],[1.25,230,254],[2.73,441,429],[3.28,441,429],[5.83,694,295],[6.31,694,295,0]]);
  }
  function tables() {
    const rows=L(['著录项|实测记录|备注','馆藏编号|Met 22.139.84|170 号展厅','文化断代|伊特鲁里亚古典期|约 450–420 BCE','实测尺寸|通长 23.2 cm|镜面 17.5 cm','碳十四区间|2396–2428 BP|± 15 yr','校准基准|Reimer et al.|Radiocarbon 62'],
      ['Field|Record|Note','Collection|Met 22.139.84|Gallery 170','Period|Etruscan|450–420 BCE','Dimensions|Length 23.2 cm|Mirror 17.5 cm','Carbon-14|2396–2428 BP|± 15 yr','Calibration|Reimer et al.|Radiocarbon 62']);
    const lines=['\\addplot[orange] table {data.csv};','\\end{axis}','\\end{tikzpicture}','',
      '\\begin{table}[htbp]','\\caption{'+L('青铜镜测量记录','Bronze mirror measurements')+'}','\\begin{tabular}{lll}','\\toprule',
      ...rows.map(r=>r.split('|').join(' & ')+' \\\\'),'\\bottomrule','\\end{tabular}','\\end{table}'];
    const table=rows.map((row,i)=>path('M0 '+(21*i)+'H262',line)+row.split('|').map((s,j)=>text([5,94,181][j],14+21*i,s,9,ink,i?400:600)).join('')).join('');
    const dialog=panel(42,136,493,291,chrome,13)+text(53,154,L('表格','Table'),10,ink,600)+
      [L('粘贴表格','Paste'),'+ '+L('行','Row'),'− '+L('行','Row'),'+ '+L('列','Col'),'− '+L('列','Col'),L('撤销','Undo')].map((s,i)=>btn(253+i*46,141,43,s)).join('')+
      rect(54,178,262,125,white,5)+group(54,178,table)+path('M142 178V303 M229 178V303',line)+
      group(54,312,code(lines.slice(6),262,84,60,8.4))+rect(332,166,201,230,white,6)+
      text(349,192,L('属性','Properties'),10,muted,600)+L(['三线表','table 环境','转义特殊字符'],['Booktabs','Table environment','Escape characters']).map((s,i)=>
        text(350,212+i*23,s,9)+rect(487,202+i*23,24,13,i?line:blue,7)+circle(i?494:504,208.5+i*23,5,'white')).join('')+
      text(350,292,L('标题与标签','Caption and label'),10,muted,600)+btn(350,303,159,L('表题','Table caption'))+btn(350,332,159,'tab:results')+
      btn(443,401,39,L('取消','Cancel'))+btn(487,401,39,L('应用','Apply'),true);
    const mirror=rect(0,0,83,111,'#dfddd7')+path('M42 59L44 96','#454537',5)+circle(42,47,28,'url(#demo-bronze)')+
      repeat(30,i=>'<ellipse cx="42" cy="33" rx="4" ry="11" transform="rotate('+12*i+' 42 47)" stroke="#c59f69" stroke-opacity=".44" fill="none" stroke-width=".55"/>')+
      circle(42,47,6,'#795e43')+circle(42,47,4,'#38413a');
    const chart=repeat(5,i=>path('M0 '+i*11+'H170M'+i*40+' 0V44','#ddd',.6))+rect(45,0,69,44,'#da963717')+
      path('M0 5'+repeat(51,i=>' L'+3.32*i+' '+(5+.68*i-3*Math.sin(i*.32)+1.2*Math.cos(2*i))),'#d57c38',1.1);
    const pdf=rect(15,46,340,228,'white',3,'#dce0e6')+text(31,76,L('伊特鲁里亚青铜镜断代与古典期碳十四校准分析','Etruscan bronze mirror and radiocarbon calibration'),7,paperInk,600,serif)+
      path('M31 85H338','#dcdde0')+group(43,106,mirror)+group(166,111,chart)+text(166,103,'IntCal20     ·     1000–200 BCE',5,paperInk)+
      group(149,185,'<g style="--demo-ink:#252628;--demo-edge:#ccc">'+table+'</g>',.46)+text(32,230,'Metropolitan Museum of Art    ·    22.139.84',5,paperInk)+tools(83,309,76);
    return editor(30,96,518,348,'arch_'+lang+'.tex',group(0,32,code(lines,518,299,55,10.1,7)))+
      editor(561,96,370,348,'arch…',pdf,true)+layer(dialog,.82,5.34)+
      layer(rect(230,199,86,21,'#287aff0d',2,blue),2.7,5.25,0)+
      cursor([[0,143,254,0],[.75,143,254],[1.56,158,217],[2.68,272,209],[4.26,272,209],[5.29,502,411],[5.8,502,411,0]]);
  }
  function beamer() {
    const titles=L(['星系演化与宇宙大尺度结构','斯蒂芬五重星系与宇宙膨胀','引力透镜与潮汐激波动力学','后续光谱观测计划'],
      ['Galaxies and cosmic structure','Stephan’s Quintet and expansion','Lensing and tidal shocks','Spectroscopic follow-up']);
    const stars=repeat(235,i=>circle((i*137.39)%306,(i*i*1.69)%170,i%7?.45:1.05,i%4?'#ffddba99':'#f4f9ff'));
    const galaxies=[[64,90,-25],[115,75,30],[76,130,14],[92,110,-50],[95,68,29]].map(([x,y,a])=>
      '<ellipse cx="'+x+'" cy="'+y+'" rx="21" ry="10" fill="url(#demo-galaxy)" transform="rotate('+a+' '+x+' '+y+')"/>').join('');
    const slide=i=>rect(0,0,307,172,'#060a13',2)+(i===0?rect(0,0,307,172,'url(#demo-sky)',2)+stars+
      text(16,69,L('星系演化与','Galaxies and'),18,'white',700)+text(16,91,L('宇宙大尺度结构','cosmic structure'),18,'white',700)+path('M16 116h65','white'):
      text(16,24,titles[i],10,'white',700)+path('M16 31h83','#e4ac6a')+
      (i===1?rect(16,39,127,119,'#100e12',6,'#282839')+stars+galaxies+
      rect(152,39,139,46,'#0d1422',5,'#243048')+text(159,50,'FRIEDMANN',6,'#8bceff',600)+text(159,65,'H²(z) = H₀² [ Ωₘ (1 + z)³ + ΩΛ ]',9,'white',400,serif)+
      text(159,79,'θᴇ = √(4GM Dₗₛ / c² Dₗ Dₛ)',8,'#efb565',400,serif)+rect(152,91,139,67,'#0d1422',5,'#243048')+
      text(159,102,'PLANCK   2018',6,'#8bceff')+['H₀       67.4 ± 0.5       km s⁻¹ Mpc⁻¹','Ωₘ      0.315 ± 0.007','ΩΛ      0.685 ± 0.007','t₀        13.797 ± 0.023 Gyr'].map((s,j)=>text(159,116+11*j,s,7,'white',400,mono)).join(''):
      text(16,74,i===2?'θᴇ = √(4GM Dₗₛ / c² Dₗ Dₛ)':'JWST   ·   NIRSpec    /    MIRI',14,'white',400,serif)+path('M16 92h164m-164 10h120','#adb8cb')));
    const sidebar=btn(8,44,94,L('＋ 新建','＋ New'))+btn(106,44,55,L('总览','Overview'))+btn(166,44,28,'↗')+
      text(23,88,L('单页         导言         全文','Slide       Preamble       All'),10)+btn(8,101,183,L('筛选…','Filter…'))+btn(8,433,185,L('文档设置','Settings'));
    function page(i) {
      const lines=['\\begin{frame}[plain]{',titles[i]+'}',i?'  \\cosmosQuintetSlide%':'  \\cosmosCoverSlide%', '  {'+titles[i]+'}',i?'  {Planck 2018}':'  {Cosmology}',i?'  {jwst_quintet.jpg}':'  {carina.jpg}',
        ...(i?['  {\\fontsize{6.8}{8}', '  \\selectfont\\color{iceaccent}', '  \\texttt{FRIEDMANN}}','  \\[ H^2(z) = H_0^2 \\bigl[','  \\Omega_m (1+z)^3 +','  \\Omega_\\Lambda\\bigr] \\]','  \\[ \\theta_E = \\sqrt{','  \\frac{4GM}{c^2}', '  \\frac{D_{LS}}{D_L D_S}} \\]']:[]),'\\end{frame}'];
      return rect(7,136+28*i,186,24,line,6)+rect(10,141+28*i,2,14,blue)+
        titles.map((s,j)=>text(16,153+28*j,(j+1)+'    '+s,10,ink,j===i?600:400)).join('')+
        group(204,36,code(lines,322,428,i?60:53,11.6,0))+text(539,55,(i+1)+'   '+titles[i],10,ink,500)+
        group(543,164,slide(i))+text(542,454,'←    '+(i+1)+' / 4    →',10)+text(755,454,L('逐步显示    备注    导出','Steps   Notes   Export'),9);
    }
    const overview=group(112,74,crystal(736,405,15))+text(130,100,L('幻灯片总览（共 4 页）','Slide overview   ·   4 slides'),12,ink,600)+
      btn(783,84,51,L('关闭','Close'))+rect(305,123,168,122,'none',5,blue)+
      titles.map((s,i)=>group(135+175*i,130,group(0,0,slide(i),.5)+text(1,104,(i+1)+'   '+s,9))).join('');
    return editor(47,28,866,484,'astro_'+lang+'.tex',sidebar+layer(page(0),0,1.96,0)+layer(page(1),1.96,0,0))+
      layer(overview,3.98)+cursor([[0,201,177,0],[1.35,201,177],[1.96,144,208],[3,144,208],[3.93,177,82],[4.72,322,183,0]]);
  }
  const scenes = {tables,beamer,sync,workspace};
  const durations = {tables:7.7,beamer:7,sync:8.17,workspace:8.43};
  const seconds = durations[scene];
  svg.innerHTML = '<defs>'+
      '<linearGradient id="layout-glass" x2="0" y2="1"><stop stop-color="var(--demo-sheet)" stop-opacity=".98"/>'+
      '<stop offset=".55" stop-color="var(--demo-sheet)" stop-opacity=".84"/>'+
      '<stop offset="1" stop-color="var(--demo-sheet)" stop-opacity=".96"/></linearGradient>'+
      '<linearGradient id="layout-rim" x2=".4" y2="1"><stop stop-color="#fff"/><stop offset=".52" stop-color="#c0d5ef" stop-opacity=".5"/>'+
      '<stop offset="1" stop-color="#7496cd" stop-opacity=".55"/></linearGradient>'+
    '<radialGradient id="demo-bronze"><stop stop-color="#a1724e"/><stop offset=".38" stop-color="#2d453d"/><stop offset=".83" stop-color="#614935"/><stop offset="1" stop-color="#2c3737"/></radialGradient>'+
    '<radialGradient id="demo-galaxy"><stop stop-color="white"/><stop offset=".35" stop-color="#ffbf9ecc"/><stop offset="1" stop-color="#899cf400"/></radialGradient>'+
    '<linearGradient id="demo-sky" x2=".65" y2="1"><stop stop-color="#020616"/><stop offset=".57" stop-color="#184771"/><stop offset=".65" stop-color="#df9058"/><stop offset=".86" stop-color="#78372a"/><stop offset="1" stop-color="#321a22"/></linearGradient>'+
    '</defs>'+scenes[scene]();
  // Use one animation as the completion signal. No JS frame loop or polling.
  return tracks.map(({id,frames})=>{
    if (frames[0].time > 0) frames.unshift({...frames[0],time:0});
    frames.push({...frames[frames.length-1],time:seconds});
    const animation = svg.querySelector('#'+id).animate(
      frames.map(({time,...style})=>({...style,offset:time/seconds})),
      {duration:seconds*1000,fill:'both'});
    animation.pause();
    return animation;
  });
}
