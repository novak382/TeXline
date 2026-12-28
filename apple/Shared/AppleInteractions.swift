import WebKit

/// Apple input is mapped onto the existing viewer commands. Keep the CodeMirror
/// surface, touch scrolling, links and annotation tools in charge of their input.
@MainActor
enum AppleInteractions {
    static let script = #"""
    (() => {
      if (location.protocol !== 'texline-app:' || location.hostname !== 'app') return;
      const ipad = window.__TEXLINE_PLATFORM__ === 'ipados';
      const byId = id => document.getElementById(id);
      const visible = el => !!el?.getClientRects().length;
      const pdfAt = (x,y) => {
        const hit = document.elementFromPoint(x,y);
        if (!hit || hit.closest('.modal-backdrop,.popover,button,input,textarea')) return null;
        return hit.closest('#pdf-scroll,#emb-pdf-scroll');
      };
      let zoomTarget, paperZoom, readerPage, baseline = 1, pendingZoom = 0;
      // A full sheet is the boundary between ordinary PDF magnification
      // and the article. An extra, deliberate inward pinch passes through.
      function fittedPage(hit, scroll) {
        if (!ipad || !window.__TEXLINE_PAPER__ || !scroll || scroll.id !== 'emb-pdf-scroll' ||
            !byId('shell')?.classList.contains('pad-reading') ||
            hit?.closest('.marquee-active,.cite-pick-mode,.grab-mode,.pdf-link-hot')) return;
        const page = hit?.closest('.pdf-page-wrap');
        if (!page || !scroll.contains(page)) return;
        const box = page.getBoundingClientRect();
        if (box.width > 0 && box.height > 0 && box.width <= scroll.clientWidth+2 &&
            box.height <= scroll.clientHeight+2) return page;
      }
      // One continuous coordinate. Never accumulate overshoot at an endpoint.
      // Only the neighbouring, read-only map layers can change during tracking.
      // Moving a cursor or opening a chapter requires an actual release.
      const depthNames = ['overview','relations','source'];
      const sendZoom = amount => window.dispatchEvent(new CustomEvent('texline-glass-zoom',{detail:{amount,coalesced:true}}));
      const step = delta => window.dispatchEvent(new CustomEvent('texline-paper-step',{detail:delta}));
      const level = root => root ? depthNames.indexOf(root.dataset.level) : 2;
      function startZoom(hit) {
        if (!window.__TEXLINE_PAPER__ || !hit?.closest('.pm-scene,.pm-board,.tex-preview-lens,.pm-peek')) return;
        const root = document.querySelector('.paper-map');
        const origin = level(root);
        if (origin < 0 || root?.querySelector('[data-find],.pm-actions')) return;
        const owner = root || hit.closest('.tex-preview-lens,.pm-peek');
        if (!owner) return;
        const cold = matchMedia('(prefers-reduced-motion: reduce)').matches || !!byId('shell')?.classList.contains('reduce-motion');
        return {root,owner,origin,depth:origin,velocity:0,stamp:performance.now(),cold,
          indicator:root?.querySelector('.pm-scale'),
          selection:root?.querySelector('.pm-focus')?.dataset.pmNode};
      }
      const valid = z => z.owner.isConnected && (!z.root || (
        !z.root.querySelector('[data-find],.pm-actions') &&
        z.selection === z.root.querySelector('.pm-focus')?.dataset.pmNode));
      function showProgress() {
        pendingZoom = 0;
        const z = paperZoom;
        if (!z || z.cold || !valid(z)) return;
        let at = level(z.root);
        if (z.root && z.origin < 2 && at < 2) {
          if (at === 0 && z.depth >= .78) step(1);
          else if (at === 1 && z.depth <= .22) step(-1);
          at = level(z.root);
        }
        const amount = Math.max(-1,Math.min(1,z.depth-at));
        if (z.root) {
          const scene = z.root.querySelector('.pm-scene');
          if (scene !== z.scene) {
            z.scene = scene;
            const anchor = scene?.querySelector('.pm-focus');
            if (anchor) {
              const x = anchor.offsetLeft + (scene.hasAttribute('data-pm-rail') ? 0 : anchor.offsetWidth/2);
              const y = anchor.offsetTop + anchor.offsetHeight/2;
              // Finish layout reads before the first style mutation. Alternating
              // the two forces WebKit to flush style once per neighbouring node.
              const pivots = Array.from(scene.querySelectorAll('.pm-node,.pm-connections'),
                el => [el,(x-(el.offsetLeft||0))+'px '+(y-(el.offsetTop||0))+'px']);
              for (const [el,pivot] of pivots) el.style.setProperty('--paper-pivot',pivot);
            }
          }
          if (z.root.dataset.tracking === undefined) z.root.dataset.tracking = '';
          // Only the depth marker consumes this value. Keep its invalidation
          // outside the map subtree, especially the typeset equation.
          z.indicator?.style.setProperty('--paper-progress',String(z.depth));
          z.scene?.style.setProperty('--paper-scale',String(1 + .07 * amount));
        }
        sendZoom(amount);
      }
      function endZoom(commit) {
        const z = paperZoom;
        const overview = commit && readerPage?.isConnected && baseline <= .56 &&
          visible(zoomTarget) && zoomTarget.contains(readerPage);
        zoomTarget = paperZoom = readerPage = null;
        if (overview) window.dispatchEvent(new Event('texline-pdf-overview'));
        if (!z) return;
        cancelAnimationFrame(pendingZoom);
        pendingZoom = 0;
        if (z.root) {
          z.root.removeAttribute('data-tracking');
          z.indicator?.style.removeProperty('--paper-progress');
          z.scene?.style.removeProperty('--paper-scale');
        }
        sendZoom(0);
        if (!valid(z)) return;
        const impulse = performance.now()-z.stamp < 90 ? Math.max(-.14,Math.min(.14,z.velocity*55)) : 0;
        const to = commit ? Math.round(Math.max(0,Math.min(2,z.depth + impulse))) : z.origin;
        const delta = to-level(z.root);
        if (delta) step(delta);
      }
      window.addEventListener('blur',()=>endZoom(false));
      window.addEventListener('pagehide',()=>endZoom(false));
      window.addEventListener('texline-paper-abort',()=>endZoom(false));
      window.__texlineGesture = (kind, x, y, scale) => {
        if (kind === 'begin') {
          endZoom(false);
          const hit = document.elementFromPoint(x,y);
          paperZoom = startZoom(hit);
          zoomTarget = paperZoom ? null : pdfAt(x,y);
          readerPage = fittedPage(hit,zoomTarget);
          baseline = 1;
        }
        if (kind === 'end' || kind === 'cancel') { endZoom(kind === 'end'); return; }
        if (paperZoom && kind === 'change' && Number.isFinite(scale) && scale > 0) {
          const z = paperZoom, now = performance.now();
          const next = Math.max(0,Math.min(2,z.depth + Math.log(scale / baseline)/.28));
          z.velocity = (next-z.depth)/Math.max(8,now-z.stamp);
          z.stamp = now;
          z.depth = next;
          baseline = scale;
          if (!pendingZoom && !z.cold) pendingZoom = requestAnimationFrame(showProgress);
          return;
        }
        if (kind === 'fit') {
          const target = pdfAt(x,y);
          if (target) byId(target.id === 'pdf-scroll' ? 'pdf-zoom-label' : 'emb-zoom-label')?.click();
          return;
        }
        if (!visible(zoomTarget) || !(scale > 0)) return;
        // Continue delivering ordinary reader zoom, including when a pinch
        // stops short of the overview. An outward start cancels the handoff.
        if (readerPage && scale > 1.04) readerPage = null;
        const ratio = scale / baseline;
        if (Number.isFinite(ratio) && Math.abs(Math.log(ratio)) > 0.001) {
          baseline = scale;
          zoomTarget.dispatchEvent(new WheelEvent('wheel', {ctrlKey:true, clientX:x, clientY:y, deltaY:Math.max(-18,Math.min(18,-Math.log(ratio)/0.008)),cancelable:true}));
        }
      };
      const observe = () => {
        const shell = byId('shell');
        if (!shell) return;
        const scroll = byId('pdf-scroll'), badge = byId('pdf-lt-badge');
        if (scroll) scroll.tabIndex=-1;
        const bar = !ipad && byId('buffer-tabs'), dirty = !ipad && byId('file-dirty');
        // Send only the tab strip's metadata. Never observe the editing DOM.
        const readTabs = () => Array.from(bar.children, t => ({
          id:t.dataset.bufferId, title:(t.querySelector('.buffer-tab-name')?.textContent || '').slice(0,240),
          active:t.classList.contains('active'), dirty:t.classList.contains('is-dirty')
        }));
        let last;
        const send = () => {
          const state = { focus: shell.classList.contains('focus-mode') || (ipad && shell.classList.contains('pad-immersive')),
            cite: !!scroll?.classList.contains('cite-pick-mode'),
            diff: !!badge?.matches('.is-onion,.is-split,.is-blink') };
          if (bar) {
            state.tabs = readTabs();
            state.edited = !!dirty && dirty.style.display !== 'none';
          }
          const stamp = JSON.stringify(state);
          if (stamp !== last) window.webkit.messageHandlers.texline.postMessage({appleChrome:state});
          last = stamp;
        };
        const changes = new MutationObserver(send);
        for (const el of [shell,scroll,badge]) if (el) changes.observe(el,{attributeFilter:['class']});
        if (bar) changes.observe(bar,{subtree:true,childList:true,characterData:true,attributeFilter:['class']});
        if (dirty) changes.observe(dirty,{attributeFilter:['style']});
        send();
      };
      const app = byId('app');
      if (byId('shell')) observe();
      else if (app) {
        const mounted = new MutationObserver(() => {
          if (byId('shell')) { mounted.disconnect(); observe(); }
        });
        mounted.observe(app,{childList:true});
      }
      // A horizontal trackpad stroke turns one page. Leave pan, inertial
      // scrolling and text editing untouched when the page exceeds the pane.
      let wheelAt = 0, horizontal = 0, vertical = 0, turned = false, lastPane;
      const turn = (pane, next) => {
        if (!visible(pane)) return;
        const prefix = pane.id === 'pdf-scroll' ? 'btn-pdf-' : 'emb-btn-';
        byId(prefix + (next ? 'next' : 'prev'))?.click();
      };
      document.addEventListener('wheel', event => {
        const pane = event.target.closest?.('#pdf-scroll,#emb-pdf-scroll');
        if (!pane || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey ||
            event.deltaMode !== 0 || pane.scrollWidth > pane.clientWidth+2) return;
        if (pane !== lastPane || event.timeStamp - wheelAt > 260) {
          horizontal=vertical=0; turned=false; lastPane=pane;
        }
        wheelAt=event.timeStamp;
        horizontal+=event.deltaX; vertical+=Math.abs(event.deltaY);
        if (!turned && Math.abs(horizontal)>85 && Math.abs(horizontal)>vertical*2.8) {
          turned=true;
          turn(pane,horizontal>0);
        }
      },{passive:true});
      const sendKey = (target,key,mods={}) => target?.dispatchEvent(new KeyboardEvent('keydown',
        {key,metaKey:true,bubbles:true,cancelable:true,...mods}));
      const blocked = () => document.querySelector('.modal-backdrop.visible, .palette-backdrop.visible');
      const pane = () => byId('pdf-scroll') || byId('emb-pdf-scroll');
      const tab = index => document.querySelectorAll('#buffer-tabs .buffer-tab')[index]?.click();
      // Native menus handle arrow keys and selection without focusing hidden HTML buttons.
      const styles = document.createElement('style');
      styles.textContent = '.menu-item:focus-visible{outline:2px solid var(--accent,#2563eb);outline-offset:-2px;background:var(--bg-hover)}';
      // The desktop viewer reserves 48 CSS px in computeScale(). Wider
      // padding creates phantom horizontal overflow even at Fit Width.
      styles.textContent += '#pdf-scroll{padding-inline:24px}#pdf-scroll,#emb-pdf-scroll{align-items:safe center}';
      document.head.appendChild(styles);
      // WebKit can keep an exiting display transition hit-testable, especially
      // when a window is inactive. Never let a closed menu intercept PDF input.
      styles.textContent += '.popover:not(.visible),#submenu-portal:not(.visible){visibility:hidden!important;pointer-events:none!important;transition:none!important}';
      // Materialize the existing dynamic menu, including lazy submenu actions.
      // Keep the original closures in this document, scoped to this opening.
      let menuSequence = 0, currentMenu;
      const sendMenu = appleMenu => window.webkit.messageHandlers.texline.postMessage({appleMenu});
      const startMenu = pop => {
        const actions = new Map(), sequence = ++menuSequence;
        let serial = 0;
        const read = container => Array.from(container.children, node => {
          const id = ++serial;
          if (node.matches('.popover-sep')) return {id,kind:'separator'};
          if (node.matches('.popover-section-label')) return {id,kind:'header',title:node.textContent};
          const sub = node.matches('.submenu-wrap');
          const button = sub ? node.querySelector('button') : node;
          if (!button?.matches('button.menu-item,button.project-file-item')) return null;
          const entry = {id,kind:'button',enabled:!button.disabled,
            title:(button.querySelector('span') || button).textContent.trim(),
            shortcut:button.querySelector('.kbd-hint')?.textContent || '',
            checked:button.matches('.active-check,.current')};
          // Slide actions use inline Windows key hints instead of .kbd-hint.
          if (!pop.id && !entry.shortcut) {
            const suffix = entry.title.match(/ \((Ctrl\+D|Alt\+[↑↓]|F2|Delete)\)$/);
            if (suffix) {
              entry.title=entry.title.slice(0,-suffix[0].length);
              entry.shortcut=suffix[1].replace('Ctrl+','⌘').replace('Alt+','⌥').replace('Delete','⌫');
            }
          }
          if (sub) {
            button.click();
            const portal=byId('submenu-portal');
            if (!portal) return null;
            entry.children=read(portal);
          } else actions.set(id,button);
          return entry;
        });
        pop.dataset.appleMenu='true';
        const items = read(pop);
        if (!items.length || items.includes(null) || items.some(item=>item.children?.includes(null))) {
          delete pop.dataset.appleMenu; return;
        }
        currentMenu={pop,sequence,actions};
        const rect=pop.getBoundingClientRect();
        sendMenu({sequence,items,width:innerWidth,x:rect.left,y:rect.top});
      };
      window.__texlinePickMenu = (sequence,id) => {
        if (!currentMenu || currentMenu.sequence!==sequence) return;
        const {pop,actions}=currentMenu; currentMenu=null;
        if (pop.classList.contains('visible')) {
          const button = actions.get(id);
          if (button && !button.disabled) button.click();
          else document.body.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));
        }
        delete pop.dataset.appleMenu;
        if (!id && !blocked() && document.activeElement===document.body) {
          const target = pop.id.startsWith('emb-') ? byId('emb-pdf-scroll') : editorContent() || byId('pdf-scroll');
          target?.focus({preventScroll:true});
        }
      };
      const menus = new MutationObserver(records => {
        for(const el of new Set(records.map(r=>r.target))) {
          if(!el.classList.contains('visible')) {
            if(currentMenu?.pop===el) {
              sendMenu({sequence:currentMenu.sequence,dismiss:true});
              currentMenu=null;delete el.dataset.appleMenu;
            }
          } else startMenu(el);
        }
      });
      const seenMenus = new WeakSet();
      const attach = el => {
        if (seenMenus.has(el)) return;
        seenMenus.add(el);menus.observe(el,{attributes:true,attributeFilter:['class']});
        if(el.classList.contains('visible')) startMenu(el);
      };
      // Observe direct hosts, never the editor's text subtree. Beamer adds
      // transient menus directly to body. Form popovers stay in WebKit.
      const editorContent = () => document.querySelector('#editor-host .cm-content');
      const watchBody = new MutationObserver(records => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node.matches?.('.popover.visible:not(.ann-composer)')) attach(node);
            if (node.matches?.('.modal-backdrop.visible')) {
              const save = node.querySelector('#uc-save');
              if (save) save.focus({preventScroll:true});
            }
          }
        }
        if (currentMenu && !currentMenu.pop.isConnected) {
          sendMenu({sequence:currentMenu.sequence,dismiss:true});
          currentMenu=null;
        }
      });
      watchBody.observe(document.body,{childList:true});
      const attachMenus = () => {
        document.querySelectorAll('.popover').forEach(attach);
        const embedded = byId('embedded-pdf-pane');
        if (embedded) {
          new MutationObserver(() => embedded.querySelectorAll('.popover').forEach(attach))
            .observe(embedded,{childList:true});
        }
      };
      if (byId('shell')) attachMenus();
      else if (app) {
        const watch = new MutationObserver(()=>{
          if (byId('shell')) {watch.disconnect();attachMenus()}
        });
        watch.observe(app,{childList:true});
      }
      styles.textContent += '.popover[data-apple-menu],body:has(.popover[data-apple-menu]) #submenu-portal{visibility:hidden!important;pointer-events:none!important;backdrop-filter:none!important;-webkit-backdrop-filter:none!important;transition:none!important}';
      let composing = false;
      document.addEventListener('compositionstart',()=>{composing=true},true);
      document.addEventListener('compositionend',()=>{composing=false},true);
      const closePrompt = () => document.querySelector('body > .modal-backdrop.visible:last-of-type #uc-save');
      window.addEventListener('keydown', event => {
        if (event.isComposing || composing || event.keyCode===229) return;
        const save = closePrompt();
        if (save && event.key==='Tab' && !event.metaKey && !event.ctrlKey && !event.altKey) {
          const buttons = ['uc-cancel','uc-discard','uc-save'].map(byId);
          const i = buttons.indexOf(document.activeElement);
          buttons[(i+(event.shiftKey?2:1))%3]?.focus();
          event.preventDefault(); event.stopImmediatePropagation();
        }
        if (currentMenu && event.key==='Escape') {
          sendMenu({sequence:currentMenu.sequence,dismiss:true});
          window.__texlinePickMenu(currentMenu.sequence,0);
          event.preventDefault(); event.stopImmediatePropagation();
        }
      },true);
      if (!ipad) {
        window.__texlineSelectTab = id => {
          if (composing || currentMenu || blocked() || document.querySelector('#uc-cancel')) return false;
          const node = [...document.querySelectorAll('#buffer-tabs .buffer-tab')].find(t => t.dataset.bufferId === id);
          if (!node) return false;
          if (!node.classList.contains('active')) node.click();
          return true;
        };
        window.__texlineCloseTab = () => {
          if (composing || currentMenu || blocked() || document.querySelector('#uc-cancel')) return false;
          // Focus mode unmounts tab labels. Keep ⌘W scoped to the active buffer.
          if (!document.querySelector('#buffer-tabs[data-multiple],#buffer-tabs .buffer-tab')) return true;
          window.__texlineCommand('closeTab');
          return false;
        };
      }
      window.__texlineCommand = command => {
        if (composing) return;
        if (command==='s' && closePrompt()) { closePrompt().click(); return; }
        if (blocked() || currentMenu) return;
        const pdf = pane();
        switch(command) {
          case 'source': case 'split': case 'read': case 'ink':
            if (ipad) {
              const code = {source:'Digit1',split:'Digit2',read:'Digit3',ink:'KeyM'}[command];
              window.dispatchEvent(new KeyboardEvent('keydown',{metaKey:true,altKey:command!=='ink',shiftKey:command==='ink',code,cancelable:true}));
            }
            break;
          case 'ipadRemote': window.dispatchEvent(new Event('texline-ipad-connect')); break;
          case 'mainMenu': (visible(byId('btn-main-menu')) ? byId('btn-main-menu') : byId('focus-menu-btn'))?.click(); break;
          case 'projectMenu': byId('btn-file-tree')?.click(); break;
          case 'paperMap': sendKey(window, 'g', {code:'KeyG',altKey:true}); break;
          case 'scopeMenu': byId('btn-scope')?.click(); break;
          case 'viewMenu': if (visible(pdf)) (byId('btn-view-menu') || byId('emb-btn-view'))?.click(); break;
          case 'moreMenu': if (visible(pdf)) (byId('btn-more-menu') || byId('emb-btn-more'))?.click(); break;
          case 'switchPane': {
            const toEditor = !visible(pdf) || byId('embedded-pdf-pane')?.contains(document.activeElement);
            (toEditor ? editorContent() : pdf)?.focus({preventScroll:true}); break;
          }
          case 'preview': byId('btn-pdf-window')?.click(); break;
          case 'compile': (byId('btn-compile-main') || byId('btn-pdf-recompile'))?.click(); break;
          case 'engine': byId('btn-compile-main')?.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true})); break;
          case 'focus': sendKey(window,'F11',{metaKey:false}); break;
          case 'closeTab': sendKey(window,'w'); break;
          case 'nextTab': case 'prevTab':
            sendKey(window,'Tab',{metaKey:false,ctrlKey:true,shiftKey:command==='prevTab'}); break;
          case 'nextPage': case 'prevPage': turn(pdf,command==='nextPage'); break;
          case 'fit': (byId('pdf-zoom-label') || byId('emb-zoom-label'))?.click(); break;
          case 'zoomIn': case 'zoomOut': case 'actual':
            if(visible(pdf)) sendKey(pdf,{zoomIn:'=',zoomOut:'-',actual:'0'}[command]); break;
          case 'sync': sendKey(window,"'"); break;
          case 'cite': sendKey(visible(pdf) ? pdf : window, 'r', {altKey:true}); break;
          case 'compare': {
            if (!visible(pdf)) break;
            if (byId('pdf-scroll')) {
              window.dispatchEvent(new KeyboardEvent('keydown',{key:'B',shiftKey:true,bubbles:true,cancelable:true}));
            } else {
              pdf.focus({preventScroll:true});
              pdf.dispatchEvent(new KeyboardEvent('keydown',{key:'B',shiftKey:true,bubbles:true,cancelable:true}));
            }
            break;
          }
          case 'quickFix': {
            const card = document.querySelector('.tl-diag-quickfix.visible');
            const primary = card?.querySelector('[data-action="ai-fix"], [data-action="jump"]');
            if (primary) { primary.click(); break; }
            const prob = visible(byId('btn-problems')) ? byId('btn-problems') : visible(byId('focus-err-btn')) ? byId('focus-err-btn') : null;
            if (prob) { prob.click(); break; }
            document.querySelector('#diag-body .diag-item')?.click();
            break;
          }
          case 'back': (byId('btn-nav-back') || byId('emb-btn-back'))?.click(); break;
          case 'inverse': {
            if (!visible(pdf)) break;
            const r=pdf.getBoundingClientRect();
            const x=r.left+r.width/2,y=r.top+r.height/2;
            const page=document.elementFromPoint(x,y)?.closest('.pdf-page-wrap');
            if (page) page.dispatchEvent(new MouseEvent('click',{clientX:x,clientY:y,metaKey:true,bubbles:true}));
            break;
          }
          case 'context': {
            const content=editorContent();
            const rect=(document.querySelector('#editor-host .cm-cursor') || content)?.getBoundingClientRect();
            if(rect) content.dispatchEvent(new MouseEvent('contextmenu',{clientX:rect.left,clientY:rect.top+20,bubbles:true,cancelable:true}));
            break;
          }
          case 'saveAs': sendKey(window,'s',{shiftKey:true}); break;
          case 'sidebar': sendKey(window,'o',{shiftKey:true}); break;
          default: if(command.length===1) sendKey(window,command);
        }
      };
      window.addEventListener('keydown', event => {
        if (!event.isTrusted || composing || currentMenu || event.isComposing || event.keyCode===229 || event.defaultPrevented || blocked()) return;
        if (event.key==='F10' && !event.metaKey && !event.ctrlKey && !event.altKey) {
          const pdfActive=byId('pdf-scroll') || byId('embedded-pdf-pane')?.contains(document.activeElement);
          event.preventDefault();
          window.__texlineCommand(pdfActive ? (event.shiftKey?'viewMenu':'moreMenu') : (event.shiftKey?'context':'mainMenu'));
          return;
        }
        if (!event.metaKey || event.ctrlKey) return;
        if (event.shiftKey && !event.altKey && ['BracketLeft','BracketRight'].includes(event.code) && byId('editor-host')) {
          event.preventDefault(); window.__texlineCommand(event.code==='BracketLeft'?'prevTab':'nextTab');return;
        }
        if (event.altKey && !event.shiftKey) {
          const command=({KeyT:'engine',Slash:'mainMenu',KeyP:'projectMenu',KeyS:'scopeMenu',Enter:'switchPane',
            KeyV:'viewMenu',Period:'moreMenu',KeyR:'cite',BracketLeft:'prevPage',BracketRight:'nextPage'})[event.code];
          if (command && (visible(pane()) || ['engine','mainMenu','scopeMenu','projectMenu','cite'].includes(command))) {
            event.preventDefault(); event.stopImmediatePropagation(); window.__texlineCommand(command);return;
          }
        }
        if (event.altKey || event.shiftKey) return;
        if (/^Digit[1-9]$/.test(event.code) && document.querySelector('#buffer-tabs .buffer-tab')) {
          event.preventDefault(); tab(Number(event.code.slice(-1))-1);
        } else if (event.key==='Enter') {
          event.preventDefault();window.__texlineCommand('compile');
        } else if (byId('pdf-scroll') && ['[',']'].includes(event.key)) {
          event.preventDefault(); turn(pane(),event.key===']');
        }
      },true);
      if (!ipad) return;
      const insertPadSnippet = (left, right) => {
        const content = editorContent();
        const cm = content?.cmTile?.root?.view || content?.cmView?.view || null;
        if (cm) {
          if (cm.composing || cm.state.readOnly) return;
          const { from, to } = cm.state.selection.main;
          const selected = right ? cm.state.sliceDoc(from, to) : '';
          cm.dispatch({
            changes: { from, to, insert: left + selected + right },
            selection: { anchor: from + left.length + selected.length },
            userEvent: 'input.type',
            scrollIntoView: true,
          });
          cm.focus();
          return;
        }
        if (content) {
          content.focus({ preventScroll: true });
          document.execCommand('insertText', false, left + right);
        }
      };
      const upgradePadKeys = () => {
        const strip = byId('pad-keys');
        if (!strip || strip.dataset.v21Math === '1') return Boolean(strip);
        strip.dataset.v21Math = '1';
        const extras = [
          ['\\eqref{}', '\\eqref{', '}', 'eqref', '\\eqref{}'],
          ['align*', '\\begin{align*}\n  ', '\n\\end{align*}', 'align*', '\\begin{align*}'],
          ['\\mathbb{}', '\\mathbb{', '}', 'mathbb', '\\mathbb{}'],
        ];
        for (const [label, left, right, id, aria] of extras) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = label;
          btn.dataset.padTrigger = id;
          btn.setAttribute('aria-label', aria);
          btn.title = aria;
          btn.onpointerdown = e => e.preventDefault();
          btn.onclick = () => insertPadSnippet(left, right);
          strip.appendChild(btn);
        }
        return true;
      };
      const attachPadKeys = () => {
        if (upgradePadKeys()) return;
        const paneEl = byId('editor-pane');
        if (paneEl) {
          const watchPane = new MutationObserver(() => {
            if (upgradePadKeys()) watchPane.disconnect();
          });
          watchPane.observe(paneEl, { childList: true });
          return;
        }
        if (app) {
          const watchApp = new MutationObserver(() => {
            if (byId('editor-pane')) { watchApp.disconnect(); attachPadKeys(); }
          });
          watchApp.observe(app, { childList: true });
        }
      };
      attachPadKeys();
      const css = document.createElement('style');
      css.textContent = `
        :root.platform-ipados .shell:not(.focus-mode) > .chrome-top {
          padding: 0 58px 0 10px; height: 52px; flex-basis: 52px;
        }
        :root.platform-ipados .chrome-top > .tb-btn { min-width:38px; min-height:40px }
        :root.platform-ipados .chrome-top > .titlebar-drag { flex:1 1 10px; min-width:0 }
        @media (max-width:620px) {
          :root.platform-ipados .chrome-top #btn-scope { display:none }
          :root.platform-ipados .chrome-top .title-file-btn { min-width:34px; flex:0 1 auto }
        }
      `;
      document.head.appendChild(css);
      window.__texlinePencil = command => {
        const scroll = byId('emb-pdf-scroll');
        if (!visible(scroll) || !scroll.querySelector('.pdf-page-wrap') ||
            scroll.classList.contains('marquee-active') || document.querySelector('.modal-backdrop.visible')) return;
        if (byId('shell')?.classList.contains('pad-reading')) { byId('pad-ink')?.click(); return; }
        if (command === 'tools') byId('emb-btn-more')?.click();
        if (command === 'cite') scroll.dispatchEvent(new KeyboardEvent('keydown',
          {key:'r',metaKey:true,altKey:true,bubbles:true,cancelable:true}));
      };
      let pen;
      document.addEventListener('pointerdown', e => {
        pen = null;
        if (e.pointerType !== 'pen' || e.button !== 0 || e.target.closest('a,button,input,.pdf-link-hot,.pdf-ann-badge')) return;
        const page = e.target.closest('#emb-pdf-scroll .pdf-page-wrap');
        if (page && !page.closest('.marquee-active,.cite-pick-mode,.grab-mode'))
          pen = {page,x:e.clientX,y:e.clientY,id:e.pointerId,time:e.timeStamp};
      },true);
      document.addEventListener('pointermove', e => {
        if (pen?.id === e.pointerId && Math.hypot(e.clientX-pen.x,e.clientY-pen.y)>6) pen=null;
      },true);
      document.addEventListener('pointercancel', () => pen=null, true);
      document.addEventListener('pointerup', e => {
        const tap=pen; pen=null;
        if (tap?.id !== e.pointerId || e.timeStamp-tap.time>400 || !tap.page.contains(e.target)) return;
        tap.page.dispatchEvent(new MouseEvent('click',{clientX:e.clientX,clientY:e.clientY,
          bubbles:true,cancelable:true,metaKey:true}));
      },true);
    })();
    """#

    static func gesture(_ view: WKWebView, kind: String, point: CGPoint, scale: CGFloat = 1) {
        guard scale.isFinite, point.x.isFinite, point.y.isFinite else { return }
        let command = "window.__texlineGesture?.('\(kind)',\(point.x),\(point.y),\(scale))"
        view.evaluateJavaScript(command, completionHandler: nil)
    }
}
