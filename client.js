window.__ModuleLoader__.load({ id:"dsh-memory-together", factory(require) {
 const {createElement:h,useEffect,useState}=require("react")

 const SETTINGS_ENDPOINT='/memory-together/settings'
 const SETTINGS_HEADERS={'X-Memory-Together-Settings':'1','Content-Type':'application/json'}

 const ERROR_TEXT={
  invalid_request:'请求没有通过校验，请重试。',
  invalid_path:'这个记忆路径无法读取。',
  invalid_query:'搜索关键词不合适，请换一个关键词再试。',
  invalid_cursor:'搜索结果已经变化，请重新搜索。',
  invalid_archive_path:'这个归档项无法操作。',
  protected_path:'这项内容受保护，无法执行该操作。',
  not_found:'没有找到这项内容，它可能已被移动或删除。',
  archived:'这项内容已经归档，请到「管理」中恢复后再查看。',
  conflict:'目标位置已有同名内容，操作没有完成。',
  forbidden:'没有权限执行这项操作，请刷新页面后重试。',
  unauthorized:'登录状态已失效，请刷新页面后重试。',
  too_large:'请求内容过大，操作没有完成。',
  file_too_long:'这份记忆超过了单文件容量上限，无法完整显示。',
  index_too_long:'记忆索引超过了容量上限，请先精简内容。',
  total_too_long:'记忆总容量已超出上限，请先清理部分内容。',
  internal:'服务暂时出了问题，请稍后重试。',
  network:'无法连接到 Memory Together 服务，请检查连接后重试。',
  bad_response:'服务返回了无法识别的内容，请稍后重试。',
  request_failed:'操作没有完成，请稍后重试。'
 }

 const ICONS={
  book:'M12 6Q7 2 2 5v15q5-3 10 0 5-3 10 0V5q-5-3-10 1v14',
  archive:'M3 4h18v5H3zM5 9v11h14V9m-9 4h4',
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  right:'M9 5l7 7-7 7',
  left:'M15 5l-7 7 7 7',
  file:'M6 2h8l4 4v16H6zM14 2v4h4M9 12h6M9 16h6',
  trash:'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6',
  restore:'M4 11a8 8 0 1 1 2 6M4 5v6h6'
 }

 function failure(code) {
  const normalized=typeof code==='string'&&code?code:'request_failed'
  const error=Error(normalized)
  error.code=normalized
  return error
 }

 function errorText(error) {
  const code=error&&typeof error.code==='string'?error.code:''
  if(code&&ERROR_TEXT[code]) return ERROR_TEXT[code]
  if(code&&/^[a-z][a-z0-9_]{1,39}$/.test(code)) return '操作没有完成，请稍后重试。（错误码：'+code+'）'
  return '操作没有完成，请稍后重试。'
 }

 function statusErrorCode(status) {
  if(status===401||status===403) return 'forbidden'
  if(status===404) return 'not_found'
  if(status===409) return 'conflict'
  if(status===413) return 'too_large'
  if(status>=500) return 'internal'
  return 'invalid_request'
 }

 async function api(action, fields) {
  let response
  try {
   response=await fetch(SETTINGS_ENDPOINT,{
    method:'POST',
    headers:SETTINGS_HEADERS,
    body:JSON.stringify(Object.assign({action:action},fields||{}))
   })
  } catch (cause) {
   throw failure('network')
  }
  let payload=null
  try { payload=await response.json() } catch (cause) { payload=null }
  if(!response.ok) {
   throw failure(payload&&typeof payload.error==='string'?payload.error:statusErrorCode(response.status))
  }
  if(!payload||typeof payload!=='object'||Array.isArray(payload)) throw failure('bad_response')
  if(payload.ok===false) throw failure(typeof payload.error==='string'?payload.error:'request_failed')
  return payload
 }

 function switchMemory(turnOn) {
  return turnOn?api('on'):api('off')
 }

 async function readFile(path) {
  const result=await api('file-read',{path:path})
  const file=result&&result.file
  if(!file||typeof file!=='object') throw failure('not_found')
  if(file.ok===false) throw failure(typeof file.error==='string'?file.error:'request_failed')
  if(typeof file.content!=='string') throw failure('bad_response')
  return file
 }

 function fmtSize(size) {
  if(typeof size!=='number'||!isFinite(size)) return ''
  if(size<1024) return size+' B'
  return (size/1024).toFixed(1)+' KB'
 }

 function safeDecode(value) {
  try { return decodeURIComponent(value) } catch (cause) { return value }
 }

 function resolveLinkedPath(currentPath, target) {
  let raw=String(target||'').trim()
  if(!raw) return null
  if(raw.charAt(0)==='<') {
   raw=raw.slice(1)
   if(raw.charAt(raw.length-1)==='>') raw=raw.slice(0,-1)
  }
  const cut=raw.search(/[?#]/)
  if(cut!==-1) raw=raw.slice(0,cut)
  if(!raw||raw.indexOf('\\')!==-1) return null
  raw=safeDecode(raw)
  if(!raw||raw.indexOf('\\')!==-1||/[\u0000-\u001f\u007f]/.test(raw)) return null
  if(raw.charAt(0)==='/'||/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(raw)) return null
  const base=String(currentPath||'').split('/')
  base.pop()
  const parts=raw.split('/')
  for(let index=0;index<parts.length;index++) {
   const part=parts[index]
   if(!part||part==='.') continue
   if(part==='..') {
    if(!base.length) return null
    base.pop()
    continue
   }
   if(part.charAt(0)==='.') return null
   base.push(part)
  }
  if(!base.length) return null
  const resolved=base.join('/')
  if(resolved.length>320||!/\.md$/i.test(resolved)) return null
  if(resolved==='MEMORY.md'||resolved===String(currentPath||'')) return null
  return resolved
 }

 function extractLinks(content, currentPath) {
  const links=[]
  const seen={}
  const text=String(content||'')
  const pattern=/\[([^\]\n]{1,160})\]\(\s*(<[^>\n]+>|[^)\s]+)(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\s*\)/g
  let match
  while((match=pattern.exec(text))!==null) {
   const resolved=resolveLinkedPath(currentPath,match[2])
   if(!resolved||seen[resolved]) continue
   seen[resolved]=true
   const label=String(match[1]||'').trim().slice(0,120)
   links.push({path:resolved,label:label||resolved})
   if(links.length>=40) break
  }
  return links
 }

 function Icon({name,size=18}) {
  return h('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.7,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':'true','focusable':'false'},h('path',{d:ICONS[name]||ICONS.book}))
 }

 const css=`
.mt-root{box-sizing:border-box;height:100%;min-height:0;overflow:auto;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:14px/1.65 'Segoe UI','Microsoft YaHei UI',sans-serif}
.mt-root *{box-sizing:border-box}
.mt-root h1,.mt-root h2,.mt-root h3,.mt-root p,.mt-root ul,.mt-root pre{margin:0}
.mt-root :where(button){font:inherit;color:inherit;cursor:pointer}
.mt-root :where(button):disabled{cursor:default;opacity:.5}
.mt-root button:focus-visible,.mt-root input:focus-visible,.mt-root [tabindex]:focus-visible{outline:2px solid var(--dsw-alias-label-primary);outline-offset:2px}
.mt-shell{width:100%;max-width:960px;margin:0 auto;padding:26px 24px 72px}
.mt-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap;margin-bottom:4px}
.mt-brand{display:flex;align-items:center;gap:12px;min-width:0}
.mt-mark{display:grid;place-items:center;flex:none;width:42px;height:42px;border-radius:12px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-button-primary-fill)}
.mt-title{font-size:24px;line-height:1.3;font-weight:600;letter-spacing:.2px}
.mt-sub{margin-top:2px!important;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.5}
.mt-badge{display:inline-flex;align-items:center;gap:7px;flex:none;min-height:30px;padding:4px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.4;white-space:nowrap}
.mt-badge::before{content:'';width:7px;height:7px;border-radius:50%;background:var(--dsw-alias-label-secondary)}
.mt-badge.is-on{color:var(--dsw-alias-button-primary-fill);border-color:var(--dsw-alias-button-primary-fill)}
.mt-badge.is-on::before{background:var(--dsw-alias-button-primary-fill)}
.mt-tabs{display:inline-flex;gap:4px;margin:18px 0 20px;padding:4px;border:1px solid var(--dsw-alias-border-l1);border-radius:11px;background:var(--dsw-alias-bg-layer-1)}
.mt-tab{min-height:36px;padding:7px 22px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:14px;font-weight:500;line-height:1.4}
.mt-tab:hover:enabled{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.mt-tab.is-active{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover);font-weight:600;box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l1)}
.mt-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:34px;padding:6px 12px;border:1px solid transparent;border-radius:9px;background:transparent;font-size:13px;line-height:1.4;white-space:nowrap}
.mt-btn:hover:enabled{background:var(--dsw-alias-interactive-bg-hover)}
.mt-btn-primary{border-color:var(--dsw-alias-button-primary-fill);background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-inverted)}
.mt-btn-primary:hover:enabled{background:var(--dsw-alias-button-primary-hover);border-color:var(--dsw-alias-button-primary-hover)}
.mt-btn-secondary{border-color:var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary)}
.mt-btn-danger{border-color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-state-error-primary)}
.mt-alert,.mt-notice{display:flex;align-items:center;flex-wrap:wrap;gap:10px;margin:0 0 16px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);font-size:13px;line-height:1.7;overflow-wrap:anywhere}
.mt-alert{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
.mt-notice{color:var(--dsw-alias-label-primary)}
.mt-alert-text{flex:1 1 220px;min-width:0}
.mt-inline-note{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.7;overflow-wrap:anywhere}
.mt-loading{display:flex;align-items:center;justify-content:center;gap:10px;min-height:240px;padding:28px 12px;color:var(--dsw-alias-label-secondary);font-size:13px;text-align:center}
.mt-inline-loading{display:flex;align-items:center;gap:9px;padding:24px 4px;color:var(--dsw-alias-label-secondary);font-size:13px}
.mt-spinner{display:inline-block;flex:none;width:16px;height:16px;border:2px solid var(--dsw-alias-border-l2);border-top-color:var(--dsw-alias-label-secondary);border-radius:50%;animation:mt-spin .9s linear infinite}
@keyframes mt-spin{to{transform:rotate(360deg)}}
.mt-boot-error{margin-top:18px}
.mt-busy{margin-bottom:12px;padding:8px 2px}
.mt-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;min-height:180px;padding:26px 18px;text-align:center;border:1px dashed var(--dsw-alias-border-l2);border-radius:13px;background:var(--dsw-alias-bg-layer-1)}
.mt-empty-icon{display:grid;place-items:center;width:42px;height:42px;margin-bottom:6px;border-radius:12px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.mt-empty-title{font-weight:600;font-size:14px}
.mt-empty-copy{max-width:430px;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.75}
.mt-input{width:100%;min-height:42px;padding:9px 13px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:inherit;line-height:1.5}
.mt-input::placeholder{color:var(--dsw-alias-label-secondary)}
.mt-search{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:16px}
.mt-search-field{position:relative;flex:1 1 240px;min-width:0;display:flex;align-items:center}
.mt-search-icon{position:absolute;left:12px;display:grid;place-items:center;color:var(--dsw-alias-label-secondary);pointer-events:none}
.mt-search-field .mt-input{padding-left:38px}
.mt-section{margin-top:4px}
.mt-section-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:11px}
.mt-section-title{font-size:16px;line-height:1.5;font-weight:600}
.mt-section-note{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.mt-cards{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px}
.mt-card{display:flex;flex-direction:column;align-items:stretch;gap:8px;width:100%;min-width:0;min-height:132px;padding:16px 17px;border:1px solid var(--dsw-alias-border-l1);border-radius:13px;background:var(--dsw-alias-bg-layer-1);text-align:left;transition:border-color .15s ease}
.mt-card:hover:enabled{border-color:var(--dsw-alias-label-secondary)}
.mt-card-top{display:flex;align-items:flex-start;gap:9px;min-width:0}
.mt-card-icon{display:grid;place-items:center;flex:none;width:28px;height:28px;border-radius:8px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.mt-card-title{flex:1;min-width:0;font-size:15px;font-weight:600;line-height:1.55;overflow-wrap:anywhere}
.mt-card-chevron{flex:none;margin-top:4px;color:var(--dsw-alias-label-secondary)}
.mt-card-desc{flex:1;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.75;overflow-wrap:anywhere}
.mt-card-meta{display:flex;align-items:center;gap:5px;max-width:100%;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5;overflow-wrap:anywhere}
.mt-results{display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l1);border-radius:13px;background:var(--dsw-alias-bg-layer-1);overflow:hidden}
.mt-result{display:flex;align-items:flex-start;gap:12px;width:100%;padding:13px 15px;border:0;border-bottom:1px solid var(--dsw-alias-border-l1);border-radius:0;background:transparent;text-align:left}
.mt-result:last-child{border-bottom:0}
.mt-result:hover:enabled{background:var(--dsw-alias-interactive-bg-hover)}
.mt-result-icon{display:grid;place-items:center;flex:none;width:32px;height:32px;margin-top:1px;border-radius:9px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.mt-result-copy{display:flex;flex-direction:column;gap:2px;flex:1;min-width:0}
.mt-result-title{font-size:14px;font-weight:600;line-height:1.65;overflow-wrap:anywhere}
.mt-result-path{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.mt-result-snippet{margin-top:2px!important;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.75;overflow-wrap:anywhere;white-space:pre-wrap}
.mt-result-chevron{flex:none;align-self:center;color:var(--dsw-alias-label-secondary)}
.mt-detail-nav{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px}
.mt-back{display:inline-flex;align-items:center;gap:5px;min-height:34px;margin-left:-6px;padding:5px 9px;border:0;border-radius:8px;background:transparent;color:var(--dsw-alias-label-secondary);font-size:13px}
.mt-back:hover:enabled{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.mt-tag{display:inline-flex;align-items:center;min-height:24px;padding:2px 8px;border-radius:6px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5;white-space:nowrap}
.mt-article{padding:22px 24px;border:1px solid var(--dsw-alias-border-l1);border-radius:14px;background:var(--dsw-alias-bg-layer-1)}
.mt-article-title{font-size:21px;line-height:1.45;font-weight:600;overflow-wrap:anywhere}
.mt-article-meta{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;margin-top:7px!important;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.mt-article-desc{margin-top:10px!important;color:var(--dsw-alias-label-secondary);font-size:14px;line-height:1.8;overflow-wrap:anywhere}
.mt-article-body{margin-top:16px}
.mt-prose{margin:0;padding:16px 18px;max-height:60vh;overflow:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:11px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:14px/1.9 'Segoe UI','Microsoft YaHei UI',sans-serif;white-space:pre-wrap;overflow-wrap:anywhere;tab-size:2}
.mt-prose-empty{padding:22px 18px;border:1px dashed var(--dsw-alias-border-l2);border-radius:11px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.7;text-align:center}
.mt-links{margin-top:18px}
.mt-links-title{display:block;margin-bottom:8px;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:600;letter-spacing:.3px}
.mt-link-list{display:flex;flex-wrap:wrap;gap:7px}
.mt-link{display:inline-flex;align-items:center;gap:6px;max-width:100%;min-height:32px;padding:5px 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5;text-align:left;overflow-wrap:anywhere}
.mt-link:hover:enabled{border-color:var(--dsw-alias-label-secondary);background:var(--dsw-alias-interactive-bg-hover)}
.mt-article .mt-inline-note{margin-top:16px}
.mt-manage{display:flex;flex-direction:column;gap:16px}
.mt-card-panel{padding:18px 20px;border:1px solid var(--dsw-alias-border-l1);border-radius:13px;background:var(--dsw-alias-bg-layer-1)}
.mt-control{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
.mt-control-copy{flex:1 1 260px;min-width:0}
.mt-control-title{font-size:15px;font-weight:600;line-height:1.6}
.mt-control-desc{margin-top:3px!important;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.75;overflow-wrap:anywhere}
.mt-switch{display:inline-flex;align-items:center;flex:none;gap:9px;min-height:38px;padding:6px 12px 6px 9px;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.4}
.mt-switch:hover:enabled{border-color:var(--dsw-alias-label-secondary)}
.mt-switch.is-on{color:var(--dsw-alias-label-primary)}
.mt-switch-track{display:block;flex:none;width:32px;height:18px;padding:2px;border-radius:20px;background:var(--dsw-alias-border-l2);transition:background .16s ease}
.mt-switch-track.is-on{background:var(--dsw-alias-button-primary-fill)}
.mt-switch-dot{display:block;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-bg-base);transition:transform .16s ease}
.mt-switch-track.is-on .mt-switch-dot{transform:translateX(14px)}
.mt-panel-head{display:flex;align-items:baseline;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:4px}
.mt-panel-title{font-size:15px;font-weight:600;line-height:1.6}
.mt-archive-list{display:flex;flex-direction:column;margin-top:10px;padding:0;list-style:none;border-top:1px solid var(--dsw-alias-border-l1)}
.mt-archive-row{display:flex;align-items:flex-start;justify-content:space-between;gap:12px 14px;flex-wrap:wrap;padding:13px 2px;border-bottom:1px solid var(--dsw-alias-border-l1)}
.mt-archive-copy{flex:1 1 260px;min-width:0}
.mt-archive-path{font-size:14px;font-weight:600;line-height:1.65;overflow-wrap:anywhere;word-break:break-word}
.mt-archive-meta{display:flex;align-items:center;flex-wrap:wrap;gap:5px 8px;margin-top:4px;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.mt-archive-actions{display:flex;align-items:center;flex-wrap:wrap;justify-content:flex-end;gap:6px;flex:none;max-width:100%}
.mt-archive-actions .mt-btn{min-height:32px;padding:5px 10px;font-size:12px}
.mt-confirm{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px;padding:11px 13px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-base);font-size:13px;line-height:1.7}
.mt-archive-row .mt-confirm{flex:1 1 100%}
.mt-confirm-text{flex:1 1 220px;min-width:0;overflow-wrap:anywhere}
.mt-confirm-actions{display:flex;align-items:center;flex-wrap:wrap;gap:7px;flex:none}
.mt-danger-zone .mt-control-desc{margin-bottom:12px!important}
.mt-clear-confirm{margin-top:2px}
@media(max-width:720px){
 .mt-shell{padding:18px 14px 56px}
 .mt-title{font-size:21px}
 .mt-tabs{display:flex;width:100%}
 .mt-tab{flex:1;padding:7px 12px}
 .mt-cards{grid-template-columns:minmax(0,1fr)}
 .mt-card{min-height:0}
 .mt-card-panel{padding:15px}
 .mt-article{padding:17px 15px}
 .mt-article-title{font-size:19px}
 .mt-prose{padding:13px;max-height:none}
 .mt-archive-actions{flex:1 1 100%;justify-content:flex-start}
}
@media(prefers-reduced-motion:reduce){.mt-spinner{animation-duration:1.8s}.mt-switch-track,.mt-switch-dot,.mt-card{transition:none}}
 `

 function useAlive() {
  const [box]=useState(()=>({alive:true}))
  useEffect(()=>{box.alive=true;return()=>{box.alive=false}},[])
  return box
 }

 function useLock() {
  const [box]=useState(()=>({current:''}))
  return box
 }

 function Loading({label}) {
  return h('div',{className:'mt-loading',role:'status'},h('span',{className:'mt-spinner','aria-hidden':'true'}),h('span',null,label||'正在加载…'))
 }

 function InlineLoading({label}) {
  return h('div',{className:'mt-inline-loading',role:'status'},h('span',{className:'mt-spinner','aria-hidden':'true'}),h('span',null,label||'正在加载…'))
 }

 function Empty({icon,title,copy}) {
  return h('div',{className:'mt-empty'},h('span',{className:'mt-empty-icon'},h(Icon,{name:icon||'book',size:22})),h('p',{className:'mt-empty-title'},title),copy&&h('p',{className:'mt-empty-copy'},copy))
 }

 function ErrorBanner({error,onRetry,onDismiss}) {
  return h('div',{className:'mt-alert',role:'alert'},
   h('span',{className:'mt-alert-text'},errorText(error)),
   onRetry&&h('button',{type:'button',className:'mt-btn mt-btn-secondary',onClick:onRetry},'重试'),
   onDismiss&&h('button',{type:'button',className:'mt-btn mt-btn-secondary',onClick:onDismiss},'知道了')
  )
 }

 function MemoryFile({path,fallbackName,from,onBack,onOpen}) {
  const [retry,setRetry]=useState(0)
  const [state,setState]=useState({status:'loading',file:null,error:null})
  useEffect(()=>{
   let live=true
   setState({status:'loading',file:null,error:null})
   readFile(path).then(file=>{if(live)setState({status:'done',file:file,error:null})}).catch(err=>{if(live)setState({status:'error',file:null,error:err})})
   return()=>{live=false}
  },[path,retry])
  const backButton=h('button',{type:'button',className:'mt-back',onClick:onBack},h(Icon,{name:'left',size:16}),from==='search'?'返回搜索结果':'返回主题')
  if(state.status==='loading') return h('div',{className:'mt-detail'},h('div',{className:'mt-detail-nav'},backButton),h(InlineLoading,{label:'正在读取记忆…'}))
  if(state.status==='error') return h('div',{className:'mt-detail'},h('div',{className:'mt-detail-nav'},backButton),h(ErrorBanner,{error:state.error,onRetry:()=>setRetry(n=>n+1)}))
  const file=state.file
  const content=typeof file.content==='string'?file.content:''
  const title=file.name||fallbackName||file.path||path
  const description=typeof file.description==='string'?file.description:''
  const links=extractLinks(content,path)
  return h('div',{className:'mt-detail'},
   h('div',{className:'mt-detail-nav'},backButton,h('span',{className:'mt-tag'},'只读正文')),
   h('article',{className:'mt-article'},
    h('h2',{className:'mt-article-title'},title),
    h('p',{className:'mt-article-meta'},h(Icon,{name:'file',size:13}),h('span',null,file.path||path)),
    description&&h('p',{className:'mt-article-desc'},description),
    h('div',{className:'mt-article-body'},
     content.trim()?h('pre',{className:'mt-prose',tabIndex:0,'aria-label':'记忆正文，只读'},content):h('p',{className:'mt-prose-empty'},'这份记忆还没有正文。')
    ),
    links.length>0&&h('div',{className:'mt-links'},
     h('span',{className:'mt-links-title'},'正文中链接到的文件'),
     h('div',{className:'mt-link-list'},links.map(link=>h('button',{key:link.path,type:'button',className:'mt-link',title:link.path,onClick:()=>onOpen(link.path,link.label)},h(Icon,{name:'file',size:14}),h('span',null,link.label||link.path))))
    ),
    h('p',{className:'mt-inline-note'},'记忆由模型在对话中自动维护；这里只能查看。')
   )
  )
 }

 function MemoryView({space}) {
  const [queryInput,setQueryInput]=useState('')
  const [submitted,setSubmitted]=useState('')
  const [searchNonce,setSearchNonce]=useState(0)
  const [search,setSearch]=useState({status:'idle',query:'',results:[],hasMore:false,error:null})
  const [detail,setDetail]=useState(null)
  useEffect(()=>{
   const q=submitted.trim()
   if(!q) {
    setSearch({status:'idle',query:'',results:[],hasMore:false,error:null})
    return undefined
   }
   let live=true
   setSearch({status:'loading',query:q,results:[],hasMore:false,error:null})
   api('search',{query:q}).then(result=>{
    if(!live) return
    if(!Array.isArray(result.results)) throw failure('bad_response')
    setSearch({status:'done',query:q,results:result.results,hasMore:!!result.nextCursor,error:null})
   }).catch(err=>{if(live)setSearch({status:'error',query:q,results:[],hasMore:false,error:err})})
   return()=>{live=false}
  },[submitted,searchNonce])

  const memory=space&&space.memory?space.memory:{}
  const roots=Array.isArray(memory.roots)?memory.roots:[]
  const enabled=!!(space&&space.enabled)
  const activeQuery=submitted.trim()
  const searching=search.status==='loading'

  function openFile(path,label,from) {
   if(typeof path!=='string'||!path) return
   setDetail({path:path,label:label||path,from:from||'cards'})
  }

  function openLinked(path,label) {
   setDetail(current=>current?{path:path,label:label||path,from:current.from}:current)
  }

  function clearSearch() {
   setQueryInput('')
   setSubmitted('')
   setDetail(null)
   setSearch({status:'idle',query:'',results:[],hasMore:false,error:null})
   setSearchNonce(n=>n+1)
  }

  function submitSearch(event) {
   if(event&&typeof event.preventDefault==='function') event.preventDefault()
   const q=queryInput.trim()
   if(!q) { clearSearch(); return }
   if(search.status==='loading'&&search.query===q) return
   setDetail(null)
   setSubmitted(q)
   setSearch({status:'loading',query:q,results:[],hasMore:false,error:null})
   setSearchNonce(n=>n+1)
  }

  const searchForm=h('form',{className:'mt-search',role:'search',onSubmit:submitSearch},
   h('div',{className:'mt-search-field'},
    h('span',{className:'mt-search-icon','aria-hidden':'true'},h(Icon,{name:'search',size:17})),
    h('input',{className:'mt-input',type:'search',value:queryInput,onChange:event=>setQueryInput(event.target.value),placeholder:'搜索记忆中的关键词','aria-label':'搜索记忆',maxLength:200,autoComplete:'off',enterKeyHint:'search'})
   ),
   h('button',{type:'submit',className:'mt-btn mt-btn-primary',disabled:searching||!queryInput.trim()},searching?'搜索中…':'搜索'),
   (queryInput||submitted)&&h('button',{type:'button',className:'mt-btn mt-btn-secondary',onClick:clearSearch},'清除搜索')
  )

  let body
  if(detail) {
   body=h('section',{className:'mt-section','aria-label':'阅读记忆'},
    h(MemoryFile,{key:detail.path,path:detail.path,fallbackName:detail.label,from:detail.from,onBack:()=>setDetail(null),onOpen:openLinked})
   )
  } else if(activeQuery) {
   body=h('section',{className:'mt-section','aria-label':'搜索结果'},
    h('div',{className:'mt-section-head'},h('h2',{className:'mt-section-title'},'搜索结果'),h('span',{className:'mt-section-note'},'关键词：'+activeQuery)),
    searching&&h(InlineLoading,{label:'正在搜索记忆…'}),
    search.status==='error'&&h(ErrorBanner,{error:search.error,onRetry:()=>setSearchNonce(n=>n+1)}),
    search.status==='done'&&(search.results.length
     ?h('div',null,
       h('p',{className:'mt-section-note',style:{marginBottom:'10px'}},'找到 '+search.results.length+' 条结果'+(search.hasMore?'；结果较多，可换更具体的关键词':'')),
       h('div',{className:'mt-results'},search.results.map((item,index)=>h('button',{key:(item&&item.path)||('r'+index),type:'button',className:'mt-result',onClick:()=>openFile(item.path,item.name||item.path,'search')},
        h('span',{className:'mt-result-icon'},h(Icon,{name:'file',size:16})),
        h('span',{className:'mt-result-copy'},
         h('span',{className:'mt-result-title'},item.name||item.path),
         h('span',{className:'mt-result-path'},item.path),
         (item.snippet||item.description)&&h('span',{className:'mt-result-snippet'},item.snippet||item.description)
        ),
        h('span',{className:'mt-result-chevron'},h(Icon,{name:'right',size:15}))
       )))
      )
     :h(Empty,{icon:'search',title:'没有找到相关记忆',copy:'换一个关键词，或缩短关键词后再试；也可以直接打开某个主题阅读。'}))
   )
  } else {
   body=h('section',{className:'mt-section','aria-label':'记忆主题'},
    h('div',{className:'mt-section-head'},h('h2',{className:'mt-section-title'},'记忆主题'),h('span',{className:'mt-section-note'},roots.length?'共 '+roots.length+' 个主题 · 点击卡片阅读正文':'点击卡片阅读正文')),
    roots.length
     ?h('div',{className:'mt-cards'},roots.map(root=>h('button',{key:root.path,type:'button',className:'mt-card',onClick:()=>openFile(root.path,root.name,'cards')},
       h('span',{className:'mt-card-top'},
        h('span',{className:'mt-card-icon'},h(Icon,{name:'book',size:16})),
        h('span',{className:'mt-card-title'},root.name||root.path),
        h('span',{className:'mt-card-chevron'},h(Icon,{name:'right',size:15}))
       ),
       h('span',{className:'mt-card-desc'},root.description||'暂无描述'),
       h('span',{className:'mt-card-meta'},h(Icon,{name:'file',size:13}),root.path)
      )))
     :h(Empty,{icon:'book',title:'还没有可显示的主题',copy:'记忆初始化完成后，九类主题会出现在这里。'})
   )
  }

  return h('div',{className:'mt-memory'},
   !enabled&&h('div',{className:'mt-notice',role:'status'},'记忆已关闭。已有内容仍可查看，重新开启后模型才会继续读取和写入。'),
   searchForm,
   body
  )
 }

 function ManageView(props) {
  const enabled=!!props.enabled
  const busy=props.busy||''
  const busyAny=!!busy
  const archive=props.archive||{status:'idle',items:[],error:null}
  const items=Array.isArray(archive.items)?archive.items:[]
  const archiveLoading=archive.status==='loading'||archive.status==='idle'
  const countText=archive.status==='done'?'共 '+items.length+' 项':(typeof props.archiveCount==='number'?'共 '+props.archiveCount+' 项':'')
  return h('div',{className:'mt-manage'},
   h('section',{className:'mt-card-panel mt-control','aria-labelledby':'mt-toggle-title'},
    h('div',{className:'mt-control-copy'},
     h('h2',{className:'mt-control-title',id:'mt-toggle-title'},'记忆总开关'),
     h('p',{className:'mt-control-desc'},enabled?'记忆已开启：模型会在对话中按需读取和更新记忆。':'记忆已关闭：模型不会读取或写入记忆，已有内容会保留。')
    ),
    h('button',{type:'button',className:'mt-switch'+(enabled?' is-on':''),role:'switch','aria-checked':enabled,'aria-label':'记忆总开关',disabled:busyAny,onClick:props.onToggle},
     h('span',{className:'mt-switch-track'+(enabled?' is-on':''),'aria-hidden':'true'},h('span',{className:'mt-switch-dot'})),
     h('span',null,enabled?'已开启':'已关闭')
    )
   ),
   h('section',{className:'mt-card-panel','aria-labelledby':'mt-archive-title'},
    h('div',{className:'mt-panel-head'},
     h('h2',{className:'mt-panel-title',id:'mt-archive-title'},'已归档'),
     countText&&h('span',{className:'mt-section-note'},countText)
    ),
    h('p',{className:'mt-control-desc'},'已从记忆中移除的内容会暂存在这里，可以恢复到原来的位置，也可以永久删除。'),
    archiveLoading&&h(InlineLoading,{label:'正在读取归档…'}),
    archive.status==='error'&&h(ErrorBanner,{error:archive.error,onRetry:props.onRetryArchive}),
    archive.status==='done'&&items.length===0&&h(Empty,{icon:'archive',title:'没有已归档的内容',copy:'模型删除或整理掉的内容会暂存在这里。'}),
    archive.status==='done'&&items.length>0&&h('ul',{className:'mt-archive-list'},items.map(item=>{
     const path=item&&typeof item.path==='string'?item.path:''
     const original=item&&typeof item.originalPath==='string'&&item.originalPath?item.originalPath:path
     const label=original||path
     const confirming=props.pendingDelete===path
     const kind=item&&item.kind==='directory'?'目录':'文件'
     const size=fmtSize(item&&item.size)
     return h('li',{key:path||label,className:'mt-archive-row'},
      h('div',{className:'mt-archive-copy'},
       h('p',{className:'mt-archive-path'},label),
       h('div',{className:'mt-archive-meta'},
        h('span',{className:'mt-tag'},kind),
        size&&h('span',null,size),
        path&&h('span',null,'归档位置：'+path)
       )
      ),
      confirming
       ?h('div',{className:'mt-confirm',role:'group','aria-label':'永久删除确认'},
         h('span',{className:'mt-confirm-text'},'永久删除后无法恢复。'),
         h('span',{className:'mt-confirm-actions'},
          h('button',{type:'button',className:'mt-btn mt-btn-secondary',disabled:busyAny,onClick:props.onCancelDelete},'取消'),
          h('button',{type:'button',className:'mt-btn mt-btn-danger',disabled:busyAny,'aria-label':'确认永久删除 '+label,onClick:()=>props.onDelete(path,label)},'确认永久删除')
         )
        )
       :h('div',{className:'mt-archive-actions'},
         h('button',{type:'button',className:'mt-btn mt-btn-secondary',disabled:busyAny,'aria-label':'恢复 '+label,onClick:()=>props.onRestore(path,label)},'恢复'),
         h('button',{type:'button',className:'mt-btn mt-btn-danger',disabled:busyAny,'aria-label':'永久删除 '+label,onClick:()=>props.onAskDelete(path)},'永久删除')
        )
     )
    }))
   ),
   h('section',{className:'mt-card-panel mt-danger-zone','aria-labelledby':'mt-clear-title'},
    h('h2',{className:'mt-panel-title',id:'mt-clear-title'},'清空全部记忆'),
    h('p',{className:'mt-control-desc'},'删除全部记忆内容与已归档项，九类主题会回到空白。记忆开关状态保持不变。'),
    props.confirmClear
     ?h('div',{className:'mt-confirm mt-clear-confirm',role:'group','aria-label':'清空确认'},
       h('span',{className:'mt-confirm-text'},'确定清空全部记忆吗？此操作无法撤销。'),
       h('span',{className:'mt-confirm-actions'},
        h('button',{type:'button',className:'mt-btn mt-btn-secondary',disabled:busyAny,onClick:props.onCancelClear},'取消'),
        h('button',{type:'button',className:'mt-btn mt-btn-danger',disabled:busyAny,onClick:props.onClear},'确认清空')
       )
      )
     :h('div',{className:'mt-danger-action'},h('button',{type:'button',className:'mt-btn mt-btn-danger',disabled:busyAny,onClick:props.onAskClear},'清空全部记忆'))
   )
  )
 }

 function Page() {
  const alive=useAlive()
  const lock=useLock()
  const [space,setSpace]=useState(null)
  const [spaceError,setSpaceError]=useState(null)
  const [spaceNonce,setSpaceNonce]=useState(0)
  const [region,setRegion]=useState('memory')
  const [busy,setBusy]=useState('')
  const [notice,setNotice]=useState('')
  const [error,setError]=useState(null)
  const [archive,setArchive]=useState({status:'idle',items:[],error:null})
  const [archiveNonce,setArchiveNonce]=useState(0)
  const [pendingDelete,setPendingDelete]=useState('')
  const [confirmClear,setConfirmClear]=useState(false)

  useEffect(()=>{
   let live=true
   setSpace(null)
   setSpaceError(null)
   api('space').then(snapshot=>{if(live){setSpace(snapshot);setSpaceError(null)}}).catch(err=>{if(live)setSpaceError(err)})
   return()=>{live=false}
  },[spaceNonce])

  useEffect(()=>{
   if(region!=='manage') return undefined
   let live=true
   setArchive({status:'loading',items:[],error:null})
   api('archive-list').then(result=>{
    if(!live) return
    if(!Array.isArray(result.items)) throw failure('bad_response')
    setArchive({status:'done',items:result.items,error:null})
   }).catch(err=>{if(live)setArchive({status:'error',items:[],error:err})})
   return()=>{live=false}
  },[region,archiveNonce])

  async function refreshSpace() {
   try {
    const snapshot=await api('space')
    if(alive.alive){setSpace(snapshot);setSpaceError(null)}
    return snapshot
   } catch (err) {
    if(alive.alive) setSpaceError(err)
    return null
   }
  }

  async function withBusy(key,handler) {
   if(lock.current) return
   lock.current=key
   setBusy(key)
   setError(null)
   setNotice('')
   try { await handler() }
   catch (err) { if(alive.alive) setError(err) }
   finally { lock.current=''; if(alive.alive) setBusy('') }
  }

  function changeRegion(next) {
   if(next===region) return
   setRegion(next)
   setError(null)
   setNotice('')
   setPendingDelete('')
   setConfirmClear(false)
  }

  function retrySpace() {
   if(space) return refreshSpace()
   setSpaceNonce(n=>n+1)
   return undefined
  }

  function toggleMemory() {
   const enabled=!!(space&&space.enabled)
   const turningOn=!enabled
   return withBusy('toggle',async()=>{
    const result=await switchMemory(turningOn)
    const nowOn=result&&typeof result.enabled==='boolean'?result.enabled:turningOn
    if(alive.alive) setNotice(nowOn?'记忆已开启。模型会在对话中按需读取和更新记忆。':'记忆已关闭。已有记忆仍然保留，可以随时重新开启。')
    await refreshSpace()
   })
  }

  function restoreArchive(path,label) {
   return withBusy('restore:'+path,async()=>{
    try {
     await api('archive-restore',{path:path})
     if(alive.alive) setNotice('已恢复「'+label+'」。')
     await refreshSpace()
    } finally {
     if(alive.alive) setArchiveNonce(n=>n+1)
    }
   })
  }

  function deleteArchive(path,label) {
   return withBusy('delete:'+path,async()=>{
    try {
     await api('archive-delete',{path:path})
     if(alive.alive) setNotice('已永久删除「'+label+'」。')
     await refreshSpace()
    } finally {
     if(alive.alive){setPendingDelete('');setArchiveNonce(n=>n+1)}
    }
   })
  }

  function clearAll() {
   return withBusy('clear',async()=>{
    try {
     await api('clear')
     if(alive.alive) setNotice('已清空全部记忆，九类主题已回到空白。')
     await refreshSpace()
    } finally {
     if(alive.alive){setConfirmClear(false);setArchiveNonce(n=>n+1)}
    }
   })
  }

  const enabled=!!(space&&space.enabled)
  const loadingInitial=!space&&!spaceError
  return h('section',{className:'mt-root','aria-label':'Memory Together 设置','aria-busy':!!(busy||loadingInitial)},h('style',null,css),
   h('div',{className:'mt-shell'},
    h('header',{className:'mt-head'},
     h('div',{className:'mt-brand'},
      h('span',{className:'mt-mark'},h(Icon,{name:'book',size:24})),
      h('div',null,h('h1',{className:'mt-title'},'Memory Together'),h('p',{className:'mt-sub'},'长期记忆'))
     ),
     h('span',{className:'mt-badge '+(space?(enabled?'is-on':'is-off'):'is-idle')},space?(enabled?'记忆已开启':'记忆已关闭'):(spaceError?'状态未知':'状态读取中'))
    ),
    loadingInitial&&h(Loading,{label:'正在读取记忆…'}),
    !space&&spaceError&&h('div',{className:'mt-boot-error'},h(ErrorBanner,{error:spaceError,onRetry:()=>setSpaceNonce(n=>n+1)})),
    space&&h('div',{className:'mt-body'},
     h('nav',{className:'mt-tabs','aria-label':'Memory Together 设置分区'},
      h('button',{type:'button',className:'mt-tab'+(region==='memory'?' is-active':''),'aria-pressed':region==='memory',onClick:()=>changeRegion('memory')},'记忆'),
      h('button',{type:'button',className:'mt-tab'+(region==='manage'?' is-active':''),'aria-pressed':region==='manage',onClick:()=>changeRegion('manage')},'管理')
     ),
     spaceError&&h(ErrorBanner,{error:spaceError,onRetry:retrySpace}),
     error&&h(ErrorBanner,{error:error,onDismiss:()=>setError(null)}),
     notice&&h('div',{className:'mt-notice',role:'status'},notice),
     busy&&h('div',{className:'mt-inline-loading mt-busy',role:'status'},h('span',{className:'mt-spinner','aria-hidden':'true'}),h('span',null,'正在处理…')),
     region==='memory'
      ?h(MemoryView,{space:space})
      :h(ManageView,{
        enabled:enabled,
        busy:busy,
        archive:archive,
        archiveCount:typeof space.archiveCount==='number'?space.archiveCount:null,
        pendingDelete:pendingDelete,
        confirmClear:confirmClear,
        onToggle:toggleMemory,
        onRetryArchive:()=>setArchiveNonce(n=>n+1),
        onAskDelete:path=>setPendingDelete(path),
        onCancelDelete:()=>setPendingDelete(''),
        onRestore:restoreArchive,
        onDelete:deleteArchive,
        onAskClear:()=>setConfirmClear(true),
        onCancelClear:()=>setConfirmClear(false),
        onClear:clearAll
       })
    )
   )
  )
 }

 return {inject:['slots'],apply(ctx){
  const mount=()=>ctx.slots.inject('settings.section',()=>ctx.slots.register({name:'settings.section', id:'memory-together', order:15, label:()=> 'Memory Together'}, Page))
  return typeof ctx.effect==='function'?ctx.effect(mount):mount()
 }}
}})
