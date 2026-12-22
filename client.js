window.__ModuleLoader__.load({ id:"dsh-memory-together", factory(require) {
 const {createElement:h,useEffect,useRef,useState}=require("react")
 const {Switch,SegmentedTabs,Input,Button,MarkdownText,Modal,RiskConfirmation,Toast}=require("@deepseek-ai/dsh-client-ui-primitives/client")

 const SETTINGS_ENDPOINT='/memory-together/settings'
 const SETTINGS_HEADERS={'X-Memory-Together-Settings':'1','Content-Type':'application/json'}
 const EMPTY_DESCRIPTION='No entries yet.'
 const HISTORY_NOTE='查看历史不会修改当前记忆'
 const MEMORY_OFF_NOTICE='已关闭长期记忆。已有记忆和快照会保留，正在执行的操作可能继续完成。'
 const CLEAR_DESCRIPTION='将永久删除全部记忆和历史快照；开关不变，九类主题恢复为空白。此操作无法撤销。'

 const ERROR_TEXT={
  invalid_request:'请求没有通过校验，请重试。',
  invalid_path:'这个记忆路径无法读取。',
  invalid_query:'搜索关键词不合适，请换一个关键词再试。',
  invalid_cursor:'搜索结果已经变化，请重新搜索。',
  protected_path:'这项内容受保护，无法执行该操作。',
  not_found:'没有找到这项内容，它可能已被移动或删除。',
  snapshot_not_found:'没有找到这份快照或记忆文件，它可能已被清理。',
  snapshot_corrupt:'这份快照已损坏，无法读取或恢复。',
  conflict:'目标位置已有同名内容，操作没有完成。',
  busy:'有会话正在写入记忆，请稍后重试。',
  capture_failed:'恢复前保存当前记忆快照失败，操作没有执行，请稍后重试。',
  restore_failed:'恢复没有完成，请稍后重试。',
  clear_failed:'清空没有完成，请稍后重试。',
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
  search:'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  right:'M9 5l7 7-7 7',
  left:'M15 5l-7 7 7 7',
  file:'M6 2h8l4 4v16H6zM14 2v4h4M9 12h6M9 16h6',
  trash:'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6',
  restore:'M4 11a8 8 0 1 1 2 6M4 5v6h6',
  clock:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18m0 4v5l3 2'
 }

 const TOPIC_LABELS={
  'material.md':'物质生活条件',
  'relations.md':'社会关系',
  'identity.md':'身份与社会处境',
  'history.md':'个人历史',
  'ability.md':'知识与能力',
  'interests.md':'兴趣与欲望',
  'values.md':'价值观与信念',
  'activities.md':'活动与作品',
  'possibilities.md':'尚未实现的可能性'
 }

 const MARKDOWN_LABELS={
  code:{copyLabel:'复制代码',copiedLabel:'已复制'},
  footnotes:'脚注'
 }

 const MEMORY_TABS=[
  {value:'current',label:'当前记忆',id:'mt-tab-current',panelId:'mt-panel-current'},
  {value:'history',label:'历史快照',id:'mt-tab-history',panelId:'mt-panel-history'}
 ]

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

 async function listSnapshots() {
  const result=await api('snapshot-list')
  if(!result||!Array.isArray(result.items)) throw failure('bad_response')
  return {items:result.items,error:result.partial?failure('snapshot_corrupt'):null}
 }

 async function readSnapshotFile(id,path) {
  const result=await api('snapshot-read',{id:id,path:path})
  if(!result||typeof result!=='object'||typeof result.content!=='string') throw failure('bad_response')
  return {
   id:typeof result.id==='string'?result.id:id,
   path:typeof result.path==='string'?result.path:path,
   content:result.content
  }
 }

 function restoreSnapshot(id,filePath) {
  const fields={id:id}
  if(typeof filePath==='string'&&filePath) fields.path=filePath
  return api('snapshot-restore',fields)
 }

 function fmtSize(size) {
  if(typeof size!=='number'||!isFinite(size)) return ''
  if(size<1024) return size+' B'
  return (size/1024).toFixed(1)+' KB'
 }

 function pad2(value) {
  return value<10?'0'+value:''+value
 }

 function formatLocalDateKey(ms) {
  const date=new Date(ms)
  return date.getFullYear()+'-'+pad2(date.getMonth()+1)+'-'+pad2(date.getDate())
 }

 function formatLocalDate(ms) {
  const date=new Date(ms)
  return date.getFullYear()+'年'+(date.getMonth()+1)+'月'+date.getDate()+'日'
 }

 function formatClock(ms) {
  const date=new Date(ms)
  return pad2(date.getHours())+':'+pad2(date.getMinutes())+':'+pad2(date.getSeconds())
 }

 function formatLocalDateTime(ms) {
  return formatLocalDate(ms)+' '+formatClock(ms)
 }

 function basename(path) {
  const value=typeof path==='string'?path:''
  const parts=value.split('/')
  return parts[parts.length-1]||value
 }

 function topicDisplayName(path,name) {
  if(typeof name==='string'&&name.trim()) return name.trim()
  if(typeof path==='string'&&TOPIC_LABELS[path]) return TOPIC_LABELS[path]
  return basename(path)||''
 }

 function snapshotPathLabel(path) {
  if(typeof path==='string'&&TOPIC_LABELS[path]) return TOPIC_LABELS[path]
  return basename(path)||path||''
 }

 function isTopicEmpty(description) {
  const text=typeof description==='string'?description.trim():''
  return !text||text===EMPTY_DESCRIPTION
 }

 function snapshotChangePaths(current,previous) {
  const currentFiles=current&&Array.isArray(current.files)?current.files:[]
  const previousFiles=previous&&Array.isArray(previous.files)?previous.files:[]
  const previousMap={}
  const currentMap={}
  for(let index=0;index<previousFiles.length;index+=1) {
   const item=previousFiles[index]
   if(item&&typeof item.path==='string') previousMap[item.path]=item.sha256
  }
  for(let index=0;index<currentFiles.length;index+=1) {
   const item=currentFiles[index]
   if(item&&typeof item.path==='string') currentMap[item.path]=item.sha256
  }
  const changed=[]
  for(let index=0;index<currentFiles.length;index+=1) {
   const item=currentFiles[index]
   if(!item||typeof item.path!=='string') continue
   if(previousMap[item.path]!==item.sha256) changed.push(item.path)
  }
  for(let index=0;index<previousFiles.length;index+=1) {
   const item=previousFiles[index]
   if(!item||typeof item.path!=='string') continue
   if(!Object.prototype.hasOwnProperty.call(currentMap,item.path)) changed.push(item.path)
  }
  return changed
 }

 function summarizeSnapshotChanges(current,previous) {
  const changed=snapshotChangePaths(current,previous)
  if(!changed.length) return '无变化'
  const names=changed.map(snapshotPathLabel)
  if(names.length>3) return names.slice(0,2).join('、')+'等 '+names.length+' 项'
  return names.join('、')
 }

 function groupSnapshots(items) {
  const valid=[]
  const source=Array.isArray(items)?items:[]
  for(let index=0;index<source.length;index+=1) {
   const item=source[index]
   if(!item||typeof item!=='object'||typeof item.id!=='string'||typeof item.createdAt!=='number'||!isFinite(item.createdAt)) continue
   valid.push(item)
  }
  valid.sort((left,right)=>{
   if(left.createdAt!==right.createdAt) return left.createdAt-right.createdAt
   return left.id<right.id?-1:left.id>right.id?1:0
  })
  const summaries={}
  for(let index=0;index<valid.length;index+=1) {
   summaries[valid[index].id]=summarizeSnapshotChanges(valid[index],index>0?valid[index-1]:null)
  }
  const groups=[]
  for(let index=valid.length-1;index>=0;index-=1) {
   const item=valid[index]
   const key=formatLocalDateKey(item.createdAt)
   const last=groups.length?groups[groups.length-1]:null
   const row={item:item,summary:summaries[item.id]}
   if(last&&last.key===key) last.items.push(row)
   else groups.push({key:key,label:formatLocalDate(item.createdAt),items:[row]})
  }
  return groups
 }

 function safeDecode(value) {
  try { return decodeURIComponent(value) } catch (cause) { return value }
 }

 function resolveLinkedPath(currentPath,target) {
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
  for(let index=0;index<parts.length;index+=1) {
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
  if(resolved===String(currentPath||'')) return null
  return resolved
 }

 function extractLinks(content,currentPath) {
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
  }
  return links
 }

 function stripFrontMatter(raw) {
  const text=typeof raw==='string'?raw.replace(/^\uFEFF/,''):''
  const lines=text.split('\n')
  const first=(lines[0]||'').replace(/\r$/,'')
  if(first!=='---'||lines.length<3) return {body:text,name:'',description:''}
  let end=-1
  let hasField=false
  const limit=Math.min(lines.length,80)
  for(let index=1;index<limit;index+=1) {
   const line=(lines[index]||'').replace(/\r$/,'')
   if(line==='---') { end=index; break }
   if(/^[A-Za-z][A-Za-z0-9_-]*\s*:/.test(line)) hasField=true
  }
  if(end<1||!hasField) return {body:text,name:'',description:''}
  let name=''
  let description=''
  for(let index=1;index<end;index+=1) {
   const match=/^(name|description)\s*:\s*(.*)$/.exec((lines[index]||'').replace(/\r$/,''))
   if(!match) continue
   let value=match[2].trim()
   try {
    const parsed=JSON.parse(value)
    if(typeof parsed==='string') value=parsed
   } catch (cause) {
    if(value.length>=2&&((value.charAt(0)==='"'&&value.charAt(value.length-1)==='"')||(value.charAt(0)==="'"&&value.charAt(value.length-1)==="'"))) value=value.slice(1,-1)
   }
   if(match[1]==='name') name=value
   else description=value
  }
  let start=end+1
  if(start<lines.length&&(lines[start]||'').replace(/\r$/,'')==='') start+=1
  return {body:lines.slice(start).join('\n'),name:name,description:description}
 }

 function replaceImageSyntax(segment) {
  return segment
   .replace(/!\[([^\]\n]*)\]\((?:[^()\n]|\([^()\n]*\))*\)/g,(whole,alt)=>alt||'（图片）')
   .replace(/!\[([^\]\n]*)\]\[([^\]\n]*)\]/g,(whole,alt)=>alt||'（图片）')
   .replace(/!\[([^\]\n]*)\]/g,(whole,alt)=>alt||'（图片）')
   .replace(/!\[/g,'!\\[')
 }

 function neutralizeMarkdownImages(text) {
  const source=typeof text==='string'?text:''
  const lines=source.split('\n')
  const out=[]
  let fence=null
  for(let index=0;index<lines.length;index+=1) {
   const line=lines[index]
   const fenceMatch=/^\s{0,3}(`{3,}|~{3,})/.exec(line)
   if(fenceMatch) {
    const marker=fenceMatch[1].charAt(0)
    const length=fenceMatch[1].length
    if(!fence) fence={marker:marker,len:length}
    else if(fence.marker===marker&&length>=fence.len) fence=null
    out.push(line)
    continue
   }
   if(fence) {
    out.push(line)
    continue
   }
   let result=''
   let cursor=0
   while(cursor<line.length) {
    if(line.charAt(cursor)==='`') {
     let run=1
     while(line.charAt(cursor+run)==='`') run+=1
     const ticks=line.slice(cursor,cursor+run)
     const close=line.indexOf(ticks,cursor+run)
     if(close!==-1) {
      result+=line.slice(cursor,close+run)
      cursor=close+run
      continue
     }
     result+=ticks
     cursor+=run
     continue
    }
    let next=cursor
    while(next<line.length&&line.charAt(next)!=='`') next+=1
    result+=replaceImageSyntax(line.slice(cursor,next))
    cursor=next
   }
   out.push(result)
  }
  return out.join('\n')
 }

 function prepareDocument(raw,meta,fallbackName,path) {
  const parsed=meta&&typeof meta.name==='string'?{body:raw}:stripFrontMatter(raw)
  const metaName=meta&&typeof meta.name==='string'?meta.name.trim():''
  const metaDescription=meta&&typeof meta.description==='string'?meta.description.trim():''
  const rawDescription=metaDescription||parsed.description||''
  const description=isTopicEmpty(rawDescription)?'':rawDescription
  return {
   title:metaName||parsed.name||fallbackName||path,
   description:description,
   body:neutralizeMarkdownImages(parsed.body)
  }
 }

 function highlightText(text,query) {
  const source=typeof text==='string'?text:''
  const raw=typeof query==='string'?query.trim():''
  if(!raw||!source) return source
  const terms=[]
  const candidates=[raw].concat(raw.split(/\s+/))
  for(let index=0;index<candidates.length;index+=1) {
   const term=candidates[index].trim()
   if(term&&terms.indexOf(term)===-1) terms.push(term)
  }
  if(!terms.length) return source
  terms.sort((left,right)=>right.length-left.length)
  const lowerTerms=terms.map(term=>term.toLowerCase())
  const lowerSource=source.toLowerCase()
  const parts=[]
  let cursor=0
  let index=0
  let markIndex=0
  while(index<source.length) {
   let length=0
   for(let termIndex=0;termIndex<lowerTerms.length;termIndex+=1) {
    if(lowerTerms[termIndex]&&lowerSource.startsWith(lowerTerms[termIndex],index)) {
     length=lowerTerms[termIndex].length
     break
    }
   }
   if(length>0) {
    if(index>cursor) parts.push(source.slice(cursor,index))
    markIndex+=1
    parts.push(h('mark',{key:'mt-hl-'+markIndex,className:'mt-highlight'},source.slice(index,index+length)))
    index+=length
    cursor=index
   } else {
    index+=1
   }
  }
  if(!parts.length) return source
  if(cursor<source.length) parts.push(source.slice(cursor))
  return h('span',{className:'mt-highlight-wrap'},parts)
 }

 function findFocusTarget(root,key) {
  if(!root||typeof key!=='string'||!key) return null
  const nodes=root.querySelectorAll('[data-focus-key]')
  for(let index=0;index<nodes.length;index+=1) {
   const node=nodes[index]
   if(node.getAttribute('data-focus-key')!==key) continue
   if(node.disabled) continue
   if(typeof node.closest==='function'&&node.closest('[hidden]')) continue
   return node
  }
  return null
 }

 const css=`
.mt-root{box-sizing:border-box;height:100%;min-height:0;overflow:auto;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font:14px/1.65 'Segoe UI','Microsoft YaHei UI',sans-serif}
.mt-root *{box-sizing:border-box}
.mt-root [hidden]{display:none!important}
.mt-root h1,.mt-root h2,.mt-root h3,.mt-root p,.mt-root ul,.mt-root pre,.mt-root dl,.mt-root dd{margin:0}
.mt-root button:focus-visible,.mt-root input:focus-visible,.mt-root [tabindex]:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.mt-modal-body :where(button):focus-visible,.mt-modal-actions :where(button):focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary));outline-offset:2px}
.mt-shell{width:100%;max-width:960px;margin:0 auto;padding:26px 24px 72px}
.mt-head{display:flex;align-items:flex-start;justify-content:space-between;gap:14px;flex-wrap:wrap;margin-bottom:16px}
.mt-brand{display:flex;align-items:center;gap:12px;min-width:0}
.mt-mark{display:grid;place-items:center;flex:none;width:42px;height:42px;border-radius:12px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-button-primary-fill)}
.mt-title{font-size:24px;line-height:1.3;font-weight:600;letter-spacing:.2px}
.mt-sub{margin-top:2px!important;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.5}
.mt-panel{padding:16px 18px;border:1px solid var(--dsw-alias-border-l1);border-radius:13px;background:var(--dsw-alias-bg-layer-1)}
.mt-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
.mt-control-copy{flex:1 1 280px;min-width:0}
.mt-control-desc{margin-top:3px!important;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.75;overflow-wrap:anywhere}
.mt-switch-control{display:flex;align-items:center;gap:10px;flex:none}
.mt-switch-state{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5;white-space:nowrap}
.mt-alert,.mt-notice{display:flex;align-items:center;flex-wrap:wrap;gap:10px;margin:0 0 14px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);font-size:13px;line-height:1.7;overflow-wrap:anywhere}
.mt-alert{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
.mt-notice{color:var(--dsw-alias-label-primary)}
.mt-alert-text{flex:1 1 220px;min-width:0}
.mt-inline-note{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.7;overflow-wrap:anywhere}
.mt-loading{display:flex;align-items:center;justify-content:center;gap:10px;min-height:160px;padding:24px 12px;color:var(--dsw-alias-label-secondary);font-size:13px;text-align:center}
.mt-inline-loading{display:flex;align-items:center;gap:9px;padding:22px 4px;color:var(--dsw-alias-label-secondary);font-size:13px}
.mt-inline-loading.mt-busy{padding:8px 2px;margin:0 0 10px}
.mt-spinner{display:inline-block;flex:none;width:16px;height:16px;border:2px solid var(--dsw-alias-border-l2);border-top-color:var(--dsw-alias-label-secondary);border-radius:50%;animation:mt-spin .9s linear infinite}
@keyframes mt-spin{to{transform:rotate(360deg)}}
.mt-tabs{margin:18px 0 16px;max-width:360px}
.mt-section{margin-top:4px}
.mt-section-head{display:flex;align-items:baseline;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:11px}
.mt-section-title{font-size:16px;line-height:1.5;font-weight:600}
.mt-section-note{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.mt-results-note{margin-bottom:10px!important}
.mt-empty{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;min-height:170px;padding:24px 18px;text-align:center;border:1px dashed var(--dsw-alias-border-l2);border-radius:13px;background:var(--dsw-alias-bg-layer-1)}
.mt-empty-icon{display:grid;place-items:center;width:42px;height:42px;margin-bottom:6px;border-radius:12px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.mt-empty-title{font-weight:600;font-size:14px}
.mt-empty-copy{max-width:430px;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.75}
.mt-search{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:16px}
.mt-root .mt-search-input{flex:1 1 240px;min-width:0;height:36px;border-radius:9px;background:var(--dsw-alias-bg-base)}
.mt-root button.mt-topic-row,.mt-root button.mt-result-row,.mt-root button.mt-snapshot-row,.mt-root button.mt-snapshot-file-row{display:flex;align-items:flex-start;justify-content:flex-start;gap:12px;width:100%;height:auto;min-height:0;padding:13px 15px;border:0;border-bottom:1px solid var(--dsw-alias-border-l1);border-radius:0;background:transparent;color:var(--dsw-alias-label-primary);text-align:left;white-space:normal;line-height:1.6}
.mt-root button.mt-topic-row:last-child,.mt-root button.mt-result-row:last-child,.mt-root button.mt-snapshot-row:last-child,.mt-root button.mt-snapshot-file-row:last-child{border-bottom:0}
.mt-root button.mt-topic-row:hover:not(:disabled),.mt-root button.mt-result-row:hover:not(:disabled),.mt-root button.mt-snapshot-row:hover:not(:disabled),.mt-root button.mt-snapshot-file-row:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.mt-topic-list,.mt-results,.mt-snapshot-list{display:flex;flex-direction:column;border:1px solid var(--dsw-alias-border-l1);border-radius:13px;background:var(--dsw-alias-bg-layer-1);overflow:hidden}
.mt-row-icon{display:grid;place-items:center;flex:none;width:30px;height:30px;margin-top:1px;border-radius:9px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary)}
.mt-topic-copy,.mt-result-copy,.mt-snapshot-copy,.mt-snapshot-file-copy{display:flex;flex-direction:column;gap:2px;flex:1;min-width:0}
.mt-topic-name,.mt-result-title,.mt-snapshot-file-name{font-size:14px;font-weight:600;line-height:1.65;overflow-wrap:anywhere}
.mt-topic-desc{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.65;overflow-wrap:anywhere}
.mt-row-chevron{flex:none;align-self:center;color:var(--dsw-alias-label-secondary)}
.mt-result-path,.mt-snapshot-file-path{color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.55;overflow-wrap:anywhere}
.mt-result-snippet{margin-top:2px!important;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.75;overflow-wrap:anywhere;white-space:pre-wrap}
.mt-highlight{background:var(--dsw-alias-interactive-bg-hover-accent);color:var(--dsw-alias-label-primary);border-radius:3px;padding:0 2px;font-weight:600}
.mt-detail-nav{display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px}
.mt-detail-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.mt-root button.mt-back{margin-left:-6px;padding:0 9px;color:var(--dsw-alias-label-secondary);font-size:13px}
.mt-root button.mt-back:hover:not(:disabled){color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-hover)}
.mt-tag{display:inline-flex;align-items:center;min-height:24px;padding:2px 8px;border-radius:6px;background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.5;white-space:nowrap}
.mt-history-banner{display:flex;align-items:center;flex-wrap:wrap;gap:8px 12px;margin-bottom:12px;padding:10px 12px;border:1px solid var(--dsw-alias-border-l2);border-radius:10px;background:var(--dsw-alias-bg-layer-1);font-size:13px;line-height:1.7}
.mt-history-time{font-weight:600;color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
.mt-history-warning{color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
.mt-article{padding:22px 24px;border:1px solid var(--dsw-alias-border-l1);border-radius:14px;background:var(--dsw-alias-bg-layer-1)}
.mt-article-title{font-size:21px;line-height:1.45;font-weight:600;overflow-wrap:anywhere}
.mt-article-meta{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;margin-top:7px!important;color:var(--dsw-alias-label-secondary);font-size:12px;line-height:1.6;overflow-wrap:anywhere}
.mt-article-desc{margin-top:10px!important;color:var(--dsw-alias-label-secondary);font-size:14px;line-height:1.8;overflow-wrap:anywhere}
.mt-article-body{margin-top:16px}
.mt-markdown-body{margin:0;padding:16px 18px;max-height:60vh;overflow:auto;border:1px solid var(--dsw-alias-border-l1);border-radius:11px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);line-height:1.9;overflow-wrap:anywhere}
.mt-prose-empty{padding:22px 18px;border:1px dashed var(--dsw-alias-border-l2);border-radius:11px;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.7;text-align:center}
.mt-links{margin-top:18px}
.mt-links-title{display:block;margin-bottom:8px;color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:600;letter-spacing:.3px}
.mt-link-list{display:flex;flex-wrap:wrap;gap:7px}
.mt-root button.mt-link{max-width:100%;height:auto;min-height:32px;padding:5px 10px;border-radius:8px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.5;text-align:left;white-space:normal;overflow-wrap:anywhere;justify-content:flex-start}
.mt-article .mt-inline-note{margin-top:16px}
.mt-snapshot-group{margin-top:18px}
.mt-snapshot-date{margin-bottom:8px!important;color:var(--dsw-alias-label-secondary);font-size:13px;font-weight:600;line-height:1.6}
.mt-snapshot-time{flex:none;min-width:72px;font-size:13px;font-weight:600;line-height:1.7;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-primary)}
.mt-snapshot-changes{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.7;overflow-wrap:anywhere}
.mt-snapshot-file-size{flex:none;align-self:center;color:var(--dsw-alias-label-secondary);font-size:12px;white-space:nowrap}
.mt-root button.mt-danger-outline{color:var(--dsw-alias-state-error-primary);box-shadow:inset 0 0 0 1px var(--dsw-alias-state-error-primary);background:transparent}
.mt-root button.mt-danger-outline:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover-danger);box-shadow:inset 0 0 0 1px var(--dsw-alias-state-error-primary)}
.mt-danger-zone{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-top:24px;padding:16px 18px;border:1px solid var(--dsw-alias-state-error-primary);border-radius:13px;background:var(--dsw-alias-bg-layer-1)}
.mt-danger-copy{flex:1 1 260px;min-width:0}
.mt-danger-copy .mt-section-note{margin-top:4px}
.mt-modal-body{display:flex;flex-direction:column;gap:12px}
.mt-confirm-facts{display:flex;flex-direction:column;gap:10px}
.mt-fact{display:grid;grid-template-columns:76px minmax(0,1fr);gap:10px;align-items:start}
.mt-fact dt{color:var(--dsw-alias-label-secondary);font-size:13px;line-height:1.7}
.mt-fact dd{color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.7;overflow-wrap:anywhere}
.mt-fact-name{display:block;font-weight:600}
.mt-fact-path{display:block;color:var(--dsw-alias-label-secondary);font-size:12px}
.mt-modal-actions{display:flex;align-items:center;justify-content:flex-end;gap:8px;flex-wrap:wrap}
@media(max-width:720px){
 .mt-shell{padding:18px 14px 56px}
 .mt-title{font-size:21px}
 .mt-tabs{width:100%;max-width:none}
 .mt-panel{padding:14px}
 .mt-article{padding:17px 15px}
 .mt-article-title{font-size:19px}
 .mt-markdown-body{padding:13px;max-height:none}
 .mt-fact{grid-template-columns:1fr;gap:2px}
 .mt-snapshot-time{min-width:64px}
}
@media(prefers-reduced-motion:reduce){.mt-spinner{animation-duration:1.8s}.mt-tabs{transition:none}}
`

 function useAlive() {
  const [box]=useState(()=>({alive:true}))
  useEffect(()=>{box.alive=true;return()=>{box.alive=false}},[])
  return box
 }

 function useFocusRequest(rootRef) {
  const [focusRequest,setFocusRequest]=useState(null)
  const sequence=useRef(0)
  useEffect(()=>{
   if(!focusRequest) return undefined
   let cancelled=false
   let timer=null
   let tries=0
   const attempt=()=>{
    if(cancelled) return
    const root=rootRef&&rootRef.current
    if(root) {
     const target=findFocusTarget(root,focusRequest.key)
     if(target) {
      try { target.focus({preventScroll:true}) } catch (cause) { return }
      return
     }
    }
    tries+=1
    if(tries<40) timer=setTimeout(attempt,50)
   }
   attempt()
   return ()=>{cancelled=true;if(timer)clearTimeout(timer)}
  },[focusRequest])
  function requestFocus(key) {
   if(typeof key!=='string'||!key) return
   sequence.current+=1
   setFocusRequest({key:key,seq:sequence.current})
  }
  return requestFocus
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

 function Icon({name,size=18}) {
  return h('svg',{width:size,height:size,viewBox:'0 0 24 24',fill:'none',stroke:'currentColor',strokeWidth:1.7,strokeLinecap:'round',strokeLinejoin:'round','aria-hidden':'true','focusable':'false'},h('path',{d:ICONS[name]||ICONS.book}))
 }

 function ErrorBanner({error,onRetry,onDismiss}) {
  return h('div',{className:'mt-alert',role:'alert'},
   h('span',{className:'mt-alert-text'},errorText(error)),
   onRetry&&h(Button,{variant:'outline',size:'sm',onClick:onRetry},'重试'),
   onDismiss&&h(Button,{variant:'ghost',size:'sm',onClick:onDismiss},'知道了')
  )
 }

 function SnapshotBanner({time}) {
  return h('div',{className:'mt-history-banner',role:'note','aria-label':'历史快照信息 '+formatLocalDateTime(time)},
   h('span',{className:'mt-history-time'},'快照时间：'+formatLocalDateTime(time)),
   h('span',{className:'mt-history-warning'},HISTORY_NOTE)
  )
 }

 function MemoryFile(props) {
  const {source,path,fileId,fallbackName,backLabel,backFocusKey,onBack,onOpenLinked,snapshotTime,availablePaths,onRestoreFile,busyAny}=props
  const isSnapshot=source==='snapshot'
  const [retry,setRetry]=useState(0)
  const [state,setState]=useState({status:'loading',file:null,error:null})
  useEffect(()=>{
   let live=true
   setState({status:'loading',file:null,error:null})
   const pending=isSnapshot?readSnapshotFile(fileId,path):readFile(path)
   pending.then(file=>{if(live)setState({status:'done',file:file,error:null})}).catch(err=>{if(live)setState({status:'error',file:null,error:err})})
   return()=>{live=false}
  },[source,path,fileId,retry])
  const backButton=h(Button,{type:'button',variant:'ghost',size:'sm',className:'mt-back',icon:h(Icon,{name:'left',size:16}),'data-focus-key':backFocusKey,onClick:onBack},backLabel||'返回主题')
  const navRight=h('div',{className:'mt-detail-actions'},
   h('span',{className:'mt-tag'},'只读正文'),
   isSnapshot&&onRestoreFile&&h(Button,{type:'button',variant:'outline',size:'sm',className:'mt-danger-outline',icon:h(Icon,{name:'restore',size:14}),disabled:!!busyAny,onClick:()=>onRestoreFile(path,fallbackName||path)},'恢复此文件')
  )
  const nav=h('div',{className:'mt-detail-nav'},backButton,navRight)
  const banner=isSnapshot&&h(SnapshotBanner,{time:snapshotTime})
  if(state.status==='loading') return h('div',{className:'mt-detail'},banner,nav,h(InlineLoading,{label:'正在读取记忆…'}))
  if(state.status==='error') return h('div',{className:'mt-detail'},banner,nav,h(ErrorBanner,{error:state.error,onRetry:()=>setRetry(value=>value+1)}))
  const file=state.file
  const raw=typeof file.content==='string'?file.content:''
  const doc=prepareDocument(raw,file,fallbackName,path)
  const links=extractLinks(doc.body,path).filter(link=>{
   if(!isSnapshot||!Array.isArray(availablePaths)) return true
   return availablePaths.indexOf(link.path)!==-1
  })
  return h('div',{className:'mt-detail'},
   banner,
   nav,
   h('article',{className:'mt-article'},
    h('h2',{className:'mt-article-title'},doc.title),
    h('p',{className:'mt-article-meta'},h(Icon,{name:'file',size:13}),h('span',null,file.path||path)),
    doc.description&&h('p',{className:'mt-article-desc'},doc.description),
    h('div',{className:'mt-article-body'},
     doc.body.trim()
      ? h('div',{className:'mt-markdown-body',tabIndex:0,role:'region','aria-label':'记忆正文，只读'},h(MarkdownText,{text:doc.body,labels:MARKDOWN_LABELS,omitHtml:true,textInteractionSource:true}))
      : h('p',{className:'mt-prose-empty'},'这份记忆还没有正文。')
    ),
    links.length>0&&h('div',{className:'mt-links'},
     h('span',{className:'mt-links-title'},'正文中链接到的文件'),
     h('div',{className:'mt-link-list'},links.map(link=>h(Button,{key:link.path,type:'button',variant:'outline',size:'sm',className:'mt-link',title:link.path,'data-focus-key':'link:'+path+':'+link.path,icon:h(Icon,{name:'file',size:14}),onClick:()=>onOpenLinked(link.path,link.label)},link.label||link.path)))
    ),
    h('p',{className:'mt-inline-note'},'记忆由模型在对话中自动维护；这里只能查看。')
   )
  )
 }

 function CurrentMemory(props) {
  const {space,spaceError,onRetrySpace,rootRef,request,requestFocus,active}=props
  const [queryInput,setQueryInput]=useState('')
  const [submitted,setSubmitted]=useState('')
  const [searchNonce,setSearchNonce]=useState(0)
  const [search,setSearch]=useState({status:'idle',query:'',results:[],hasMore:false,error:null})
  const [detailStack,setDetailStack]=useState([])
  const detailSequence=useRef(0)
  const scrollPositions=useRef({})
  const pendingScroll=useRef(null)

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
    setSearch({status:'done',query:q,results:result.results,nextCursor:result.nextCursor,hasMore:!!result.nextCursor,error:null})
   }).catch(err=>{if(live)setSearch({status:'error',query:q,results:[],hasMore:false,error:err})})
   return()=>{live=false}
  },[submitted,searchNonce])

  useEffect(()=>{
   if(!active) return
   const key=pendingScroll.current
   if(key===null) return
   pendingScroll.current=null
   const element=rootRef&&rootRef.current
   if(!element) return
   const saved=scrollPositions.current[key]
   element.scrollTop=typeof saved==='number'?saved:0
  },[active,detailStack,submitted,search.status])

  useEffect(()=>{
   if(!request||!request.seq) return
   if(request.kind==='file') {
    setQueryInput('')
    setSubmitted('')
    setSearch({status:'idle',query:'',results:[],hasMore:false,error:null})
    detailSequence.current+=1
    const entry={id:detailSequence.current,path:request.path,label:request.label||request.path,from:'restore',backLabel:'返回主题',backFocusKey:''}
    setDetailStack([entry])
    pendingScroll.current='detail:'+entry.id
    requestFocus('current-back:'+entry.id)
   } else {
    setQueryInput('')
    setSubmitted('')
    setSearch({status:'idle',query:'',results:[],hasMore:false,error:null})
    setDetailStack([])
    pendingScroll.current='list'
    requestFocus('current-search-input')
   }
  },[request])

  const activeDetail=detailStack.length?detailStack[detailStack.length-1]:null
  const activeQuery=submitted.trim()
  const searching=search.status==='loading'
  const roots=space&&space.memory&&Array.isArray(space.memory.roots)?space.memory.roots:[]

  function currentViewKey() {
   if(activeDetail) return 'detail:'+activeDetail.id
   return activeQuery?'search:'+activeQuery:'list'
  }

  function saveScroll() {
   const element=rootRef&&rootRef.current
   if(element) scrollPositions.current[currentViewKey()]=element.scrollTop
  }

  function openFile(path,label,from,focusKey) {
   if(typeof path!=='string'||!path) return
   saveScroll()
   const parent=detailStack.length?detailStack[detailStack.length-1]:null
   const backLabel=parent?'返回上一级文件':from==='search'?'返回搜索结果':'返回主题'
   detailSequence.current+=1
   const entry={id:detailSequence.current,path:path,label:label||path,from:from||'cards',backLabel:backLabel,backFocusKey:focusKey||''}
   pendingScroll.current='detail:'+entry.id
   setDetailStack(detailStack.concat([entry]))
   requestFocus('current-back:'+entry.id)
  }

  function openLinked(path,label) {
   if(!activeDetail) return
   openFile(path,label,'file','link:'+activeDetail.path+':'+path)
  }

  function backDetail() {
   if(!detailStack.length) return
   const last=detailStack[detailStack.length-1]
   const remaining=detailStack.slice(0,-1)
   const nextView=remaining.length?'detail:'+remaining[remaining.length-1].id:(activeQuery?'search:'+activeQuery:'list')
   pendingScroll.current=nextView
   setDetailStack(remaining)
   if(last.backFocusKey) requestFocus(last.backFocusKey)
  }

  async function loadMore() {
   if(search.pending||!search.nextCursor) return
   const pending={...search,pending:true,error:null}
   setSearch(pending)
   try {
    const result=await api('search',{query:search.query,cursor:search.nextCursor})
    if(!Array.isArray(result.results)) throw failure('bad_response')
    setSearch(previous=>previous===pending?{...search,results:search.results.concat(result.results),nextCursor:result.nextCursor,hasMore:!!result.nextCursor}:previous)
   } catch(error) {
    setSearch(previous=>previous===pending?{...search,error:error}:previous)
   }
  }

  function clearSearch() {
   setQueryInput('')
   setSubmitted('')
   setSearch({status:'idle',query:'',results:[],hasMore:false,error:null})
   if(detailStack.length) setDetailStack([])
   pendingScroll.current='list'
   requestFocus('current-search-input')
  }

  function handleQueryChange(value) {
   setQueryInput(value)
   if(!value.trim()) {
    setSubmitted('')
    setSearch({status:'idle',query:'',results:[],hasMore:false,error:null})
   }
  }

  function submitSearch(event) {
   if(event&&typeof event.preventDefault==='function') event.preventDefault()
   const q=queryInput.trim()
   if(!q) { clearSearch(); return }
   if(search.status==='loading'&&search.query===q) return
   saveScroll()
   if(detailStack.length) setDetailStack([])
   setSubmitted(q)
   setSearch({status:'loading',query:q,results:[],hasMore:false,error:null})
   setSearchNonce(value=>value+1)
   pendingScroll.current='search:'+q
  }

  const searchForm=h('form',{className:'mt-search',role:'search',onSubmit:submitSearch},
   h(Input,{
    className:'mt-search-input',
    type:'search',
    value:queryInput,
    onChange:event=>handleQueryChange(event.target.value),
    placeholder:'搜索记忆中的关键词',
    'aria-label':'搜索记忆',
    maxLength:200,
    autoComplete:'off',
    enterKeyHint:'search',
    icon:h(Icon,{name:'search',size:16}),
    'data-focus-key':'current-search-input'
   }),
   h(Button,{type:'submit',variant:'primary',disabled:searching||!queryInput.trim()},searching?'搜索中…':'搜索'),
   (queryInput||submitted)&&h(Button,{type:'button',variant:'outline',onClick:clearSearch},'清除搜索')
  )

  let listBody
  if(!space) {
   listBody=spaceError
    ? h('div',{className:'mt-section'},h('p',{className:'mt-inline-note'},'记忆状态读取失败，请在上方重试。'))
    : h('div',{className:'mt-section'},h(Loading,{label:'正在读取记忆…'}))
  } else if(activeQuery) {
   listBody=h('section',{className:'mt-section','aria-label':'搜索结果'},
    h('div',{className:'mt-section-head'},h('h2',{className:'mt-section-title'},'搜索结果'),h('span',{className:'mt-section-note'},'关键词：'+activeQuery)),
    searching&&h(InlineLoading,{label:'正在搜索记忆…'}),
    search.status==='error'&&h(ErrorBanner,{error:search.error,onRetry:()=>setSearchNonce(value=>value+1)}),
    search.status==='done'&&(search.results.length
     ? h('div',null,
       h('p',{className:'mt-section-note mt-results-note'},'找到 '+search.results.length+' 条结果'),
       h('div',{className:'mt-results'},search.results.map((item,index)=>{
        const path=item&&typeof item.path==='string'?item.path:''
        const title=item&&item.name?item.name:(path||'')
        const snippet=item&&(item.snippet||item.description)?(item.snippet||item.description):''
        const focusKey='current-result:'+path
        return h(Button,{key:path||('result-'+index),type:'button',variant:'ghost',className:'mt-result-row','aria-label':'打开记忆文件 '+path,'data-focus-key':focusKey,onClick:()=>openFile(path,item&&item.name?item.name:path,'search',focusKey)},
         h('span',{className:'mt-row-icon'},h(Icon,{name:'file',size:16})),
         h('span',{className:'mt-result-copy'},
          h('span',{className:'mt-result-title'},highlightText(title,activeQuery)),
          h('span',{className:'mt-result-path'},highlightText(path,activeQuery)),
          snippet&&h('span',{className:'mt-result-snippet'},highlightText(snippet,activeQuery))
         ),
         h('span',{className:'mt-row-chevron'},h(Icon,{name:'right',size:15}))
        )
       })),
       search.error&&h(ErrorBanner,{error:search.error,onRetry:loadMore}),
       search.hasMore&&h(Button,{type:'button',disabled:!!search.pending,onClick:loadMore},search.pending?'加载中…':'加载更多')
      )
     : h(Empty,{icon:'search',title:'没有找到相关记忆',copy:'换一个关键词，或缩短关键词后再试；也可以直接打开某个主题阅读。'}))
   )
  } else {
   listBody=h('section',{className:'mt-section','aria-label':'记忆主题'},
    h('div',{className:'mt-section-head'},h('h2',{className:'mt-section-title'},'记忆主题'),h('span',{className:'mt-section-note'},roots.length?'共 '+roots.length+' 个主题 · 点击查看正文':'点击查看正文')),
    roots.length
     ? h('div',{className:'mt-topic-list'},roots.map((root,index)=>{
       const item=root&&typeof root==='object'?root:{}
       const name=topicDisplayName(item.path,item.name)||item.path||''
       const description=typeof item.description==='string'?item.description.trim():''
       const empty=isTopicEmpty(description)&&!item.hasContent
       const focusKey='current-topic:'+item.path
       return h(Button,{key:item.path||('topic-'+index),type:'button',variant:'ghost',className:'mt-topic-row','data-focus-key':focusKey,onClick:()=>openFile(item.path,item.name||name,'cards',focusKey)},
        h('span',{className:'mt-row-icon'},h(Icon,{name:'book',size:17})),
        h('span',{className:'mt-topic-copy'},
         h('span',{className:'mt-topic-name'},name),
         h('span',{className:'mt-topic-desc'},empty?'暂无记忆':description===EMPTY_DESCRIPTION||!description?'已有记忆，暂无摘要':description)
        ),
        h('span',{className:'mt-row-chevron'},h(Icon,{name:'right',size:16}))
       )
     }))
     : h(Empty,{icon:'book',title:'还没有可显示的主题',copy:'记忆初始化完成后，九类主题会出现在这里。'})
    )
  }

  return h('div',{className:'mt-current'},
   searchForm,
   h('div',{hidden:detailStack.length>0},listBody),
   detailStack.map(entry=>h('div',{key:entry.id,hidden:entry.id!==activeDetail.id},
    h(MemoryFile,{
     source:'current',
     path:entry.path,
     fallbackName:entry.label,
     backLabel:entry.backLabel,
     backFocusKey:'current-back:'+entry.id,
     onBack:backDetail,
     onOpenLinked:openLinked,
     availablePaths:null,
     onRestoreFile:null,
     busyAny:false
    })
   ))
  )
 }

 function HistoryView(props) {
  const {snapshots,onRetrySnapshots,rootRef,requestFocus,resetNonce,busyAny,onRequestRestoreFile,onRequestRestoreAll,active}=props
  const [activeSnapshot,setActiveSnapshot]=useState(null)
  const [fileStack,setFileStack]=useState([])
  const fileSequence=useRef(0)
  const scrollPositions=useRef({})
  const pendingScroll=useRef(null)

  useEffect(()=>{
   if(!resetNonce) return
   setActiveSnapshot(null)
   setFileStack([])
   pendingScroll.current='history-list'
  },[resetNonce])

  useEffect(()=>{
   if(!active) return
   const key=pendingScroll.current
   if(key===null) return
   pendingScroll.current=null
   const element=rootRef&&rootRef.current
   if(!element) return
   const saved=scrollPositions.current[key]
   element.scrollTop=typeof saved==='number'?saved:0
  },[active,activeSnapshot,fileStack,snapshots.status])

  const activeFile=fileStack.length?fileStack[fileStack.length-1]:null
  const items=snapshots&&Array.isArray(snapshots.items)?snapshots.items:[]
  const loading=!!snapshots&&snapshots.status==='loading'
  const error=snapshots?snapshots.error:null
  const groups=groupSnapshots(items)

  function historyViewKey() {
   if(activeFile) return 'file:'+activeFile.id
   if(activeSnapshot) return 'snapshot:'+activeSnapshot.id
   return 'history-list'
  }

  function saveScroll() {
   const element=rootRef&&rootRef.current
   if(element) scrollPositions.current[historyViewKey()]=element.scrollTop
  }

  function openSnapshot(item,focusKey) {
   if(!item||typeof item.id!=='string') return
   saveScroll()
   setActiveSnapshot(item)
   setFileStack([])
   pendingScroll.current='snapshot:'+item.id
   requestFocus('snapshot-back')
  }

  function backToHistoryList() {
   if(!activeSnapshot) return
   const snapshotId=activeSnapshot.id
   pendingScroll.current='history-list'
   setFileStack([])
   setActiveSnapshot(null)
   requestFocus('snapshot-row:'+snapshotId)
  }

  function openSnapshotFile(file,focusKey) {
   if(!activeSnapshot) return
   const path=typeof file==='string'?file:(file&&file.path)
   if(typeof path!=='string'||!path) return
   saveScroll()
   fileSequence.current+=1
   const id=fileSequence.current
   const backLabel=fileStack.length?'返回上一级文件':'返回快照'
   const entry={id:id,path:path,label:snapshotPathLabel(path),backLabel:backLabel,backFocusKey:focusKey||''}
   pendingScroll.current='file:'+id
   setFileStack(fileStack.concat([entry]))
   requestFocus('snapshot-back:'+id)
  }

  function openLinkedSnapshot(path,label) {
   if(!activeSnapshot||!activeFile) return
   openSnapshotFile({path:path},'link:'+activeFile.path+':'+path)
  }

  function backFromFile() {
   if(!fileStack.length||!activeSnapshot) return
   const last=fileStack[fileStack.length-1]
   const remaining=fileStack.slice(0,-1)
   pendingScroll.current=remaining.length?'file:'+remaining[remaining.length-1].id:'snapshot:'+activeSnapshot.id
   setFileStack(remaining)
   if(last.backFocusKey) requestFocus(last.backFocusKey)
  }

  if(activeSnapshot) {
   const files=Array.isArray(activeSnapshot.files)?activeSnapshot.files.slice().sort((left,right)=>{
    const leftPath=left&&typeof left.path==='string'?left.path:''
    const rightPath=right&&typeof right.path==='string'?right.path:''
    return leftPath<rightPath?-1:leftPath>rightPath?1:0
   }):[]
   const availablePaths=files.map(file=>file&&file.path).filter(path=>typeof path==='string')
   return h('div',{className:'mt-history'},
    h('div',{hidden:!!activeFile},
     h('div',{className:'mt-detail-nav'},
      h(Button,{type:'button',variant:'ghost',size:'sm',className:'mt-back',icon:h(Icon,{name:'left',size:16}),'data-focus-key':'snapshot-back',onClick:backToHistoryList},'返回历史快照'),
      h(Button,{type:'button',variant:'outline',size:'sm',className:'mt-danger-outline',icon:h(Icon,{name:'restore',size:14}),'data-focus-key':'snapshot-restore-all',disabled:!!busyAny,onClick:()=>onRequestRestoreAll(activeSnapshot)},'恢复全部记忆')
     ),
     h(SnapshotBanner,{time:activeSnapshot.createdAt}),
     h('section',{className:'mt-section','aria-label':'快照中的文件'},
      h('div',{className:'mt-section-head'},h('h2',{className:'mt-section-title'},'快照中的全部文件'),h('span',{className:'mt-section-note'},'共 '+files.length+' 个文件')),
      files.length
       ? h('div',{className:'mt-topic-list'},files.map((file,index)=>{
         const path=file&&typeof file.path==='string'?file.path:''
         const name=snapshotPathLabel(path)
         const size=file&&typeof file.size==='number'?fmtSize(file.size):''
         const focusKey='snapshot-file:'+activeSnapshot.id+':'+path
        return h(Button,{key:path||('file-'+index),type:'button',variant:'ghost',className:'mt-snapshot-file-row','aria-label':'打开快照文件 '+path,'data-focus-key':focusKey,onClick:()=>openSnapshotFile(file,focusKey)},
          h('span',{className:'mt-row-icon'},h(Icon,{name:TOPIC_LABELS[path]?'book':'file',size:16})),
          h('span',{className:'mt-snapshot-file-copy'},
           h('span',{className:'mt-snapshot-file-name'},name),
           h('span',{className:'mt-snapshot-file-path'},path)
          ),
          size&&h('span',{className:'mt-snapshot-file-size'},size),
          h('span',{className:'mt-row-chevron'},h(Icon,{name:'right',size:15}))
         )
       }))
       : h('p',{className:'mt-prose-empty'},'这份快照中没有文件记录。')
     )
    ),
    fileStack.map(entry=>h('div',{key:entry.id,hidden:entry.id!==activeFile.id},
     h(MemoryFile,{
      source:'snapshot',
      fileId:activeSnapshot.id,
      path:entry.path,
      fallbackName:entry.label,
      backLabel:entry.backLabel,
      backFocusKey:'snapshot-back:'+entry.id,
      onBack:backFromFile,
      onOpenLinked:openLinkedSnapshot,
      availablePaths:availablePaths,
      snapshotTime:activeSnapshot.createdAt,
      onRestoreFile:(path,title)=>onRequestRestoreFile(activeSnapshot,path,title),
      busyAny:busyAny
     })
    ))
   )
  }

  return h('div',{className:'mt-history'},
   h('section',{className:'mt-section','aria-label':'历史快照'},
    h('div',{className:'mt-section-head'},h('h2',{className:'mt-section-title'},'历史快照'),h('span',{className:'mt-section-note'},HISTORY_NOTE)),
    error&&h(ErrorBanner,{error:error,onRetry:onRetrySnapshots}),
    loading&&!items.length&&h(InlineLoading,{label:'正在读取历史快照…'}),
    !loading&&!error&&!items.length&&h(Empty,{icon:'clock',title:'暂无历史快照',copy:'开启长期记忆后，记忆发生变化时会自动保存快照。'}),
    items.length>0&&groups.map(group=>h('section',{key:group.key,className:'mt-snapshot-group'},
     h('h3',{className:'mt-snapshot-date'},group.label),
     h('div',{className:'mt-snapshot-list'},group.items.map(row=>{
      const snapshot=row.item
      const focusKey='snapshot-row:'+snapshot.id
      return h(Button,{key:snapshot.id,type:'button',variant:'ghost',className:'mt-snapshot-row','aria-label':'查看快照 '+formatLocalDateTime(snapshot.createdAt)+' '+row.summary,title:formatLocalDateTime(snapshot.createdAt)+' · '+row.summary,'data-focus-key':focusKey,onClick:()=>openSnapshot(snapshot,focusKey)},
       h('span',{className:'mt-row-icon'},h(Icon,{name:'clock',size:16})),
       h('span',{className:'mt-snapshot-copy'},
        h('span',{className:'mt-snapshot-time'},formatClock(snapshot.createdAt)),
        h('span',{className:'mt-snapshot-changes'},row.summary)
       ),
       h('span',{className:'mt-row-chevron'},h(Icon,{name:'right',size:15}))
      )
     }))
    ))
   )
  )
 }

 function Page() {
  const alive=useAlive()
  const lock=useRef('')
  const rootRef=useRef(null)
  const requestFocus=useFocusRequest(rootRef)
  const toastSequence=useRef(0)
  const requestSequence=useRef(0)
  const [space,setSpace]=useState(null)
  const [spaceError,setSpaceError]=useState(null)
  const [spaceNonce,setSpaceNonce]=useState(0)
  const [snapshots,setSnapshots]=useState({status:'loading',items:[],error:null})
  const [snapshotsNonce,setSnapshotsNonce]=useState(0)
  const [tab,setTab]=useState('current')
  const [busy,setBusy]=useState('')
  const [pendingEnabled,setPendingEnabled]=useState(null)
  const [toggleError,setToggleError]=useState(null)
  const [restoreTarget,setRestoreTarget]=useState(null)
  const [restoreError,setRestoreError]=useState(null)
  const [clearOpen,setClearOpen]=useState(false)
  const [clearAcknowledged,setClearAcknowledged]=useState(false)
  const [clearError,setClearError]=useState(null)
  const [toast,setToast]=useState(null)
  const [currentRequest,setCurrentRequest]=useState({seq:0,kind:'list'})
  const [historyResetNonce,setHistoryResetNonce]=useState(0)

  useEffect(()=>{
   let live=true
   setSpace(null)
   setSpaceError(null)
   api('space').then(snapshot=>{if(live){setSpace(snapshot);setSpaceError(null)}}).catch(err=>{if(live)setSpaceError(err)})
   return()=>{live=false}
  },[spaceNonce])

  useEffect(()=>{
   let live=true
   setSnapshots(previous=>({status:'loading',items:previous&&previous.items?previous.items:[],error:null}))
   listSnapshots().then(result=>{if(live)setSnapshots({...result,status:'done'})}).catch(err=>{if(live)setSnapshots(previous=>({status:'error',items:previous&&previous.items?previous.items:[],error:err}))})
   return()=>{live=false}
  },[snapshotsNonce])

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

  async function refreshSnapshots() {
   try {
    const result=await listSnapshots()
    if(alive.alive) setSnapshots({...result,status:'done'})
    return result.items
   } catch (err) {
    if(alive.alive) setSnapshots(previous=>({status:'error',items:previous&&previous.items?previous.items:[],error:err}))
    return null
   }
  }

  function showToast(text) {
   toastSequence.current+=1
   if(alive.alive) setToast({seq:toastSequence.current,text:text,tone:'success'})
  }

  const serverEnabled=!!(space&&space.enabled)
  const displayedEnabled=pendingEnabled!==null?pendingEnabled:serverEnabled
  const busyAny=!!busy
  const loadingInitial=!space&&!spaceError

  async function toggleMemory(next) {
   if(lock.current||!space) return
   const desired=typeof next==='boolean'?next:!serverEnabled
   lock.current='toggle'
   setBusy('toggle')
   setPendingEnabled(desired)
   setToggleError(null)
   try {
    const result=await switchMemory(desired)
    const nowOn=result&&typeof result.enabled==='boolean'?result.enabled:desired
    if(alive.alive) {
     setSpace(previous=>previous?Object.assign({},previous,{enabled:nowOn,stateError:false}):previous)
     setPendingEnabled(null)
    }
    await refreshSpace()
   } catch (err) {
    if(alive.alive) {
     setPendingEnabled(null)
     const actual=await refreshSpace()
     if(alive.alive&&(!actual||actual.enabled!==desired||actual.stateError)) {
      setToggleError({error:err,desired:desired})
     }
    }
   } finally {
    lock.current=''
    if(alive.alive) {
     setPendingEnabled(null)
     setBusy('')
    }
   }
  }

  function retryToggle() {
   if(toggleError) toggleMemory(toggleError.desired)
  }

  function openRestoreFile(snapshot,path,title) {
   if(lock.current) return
   setRestoreError(null)
   setRestoreTarget({kind:'file',snapshot:snapshot,path:path,title:title||path})
  }

  function openRestoreAll(snapshot) {
   if(lock.current) return
   setRestoreError(null)
   setRestoreTarget({kind:'all',snapshot:snapshot})
  }

  function closeRestoreModal() {
   if(lock.current==='restore') return
   setRestoreTarget(null)
   setRestoreError(null)
  }

  async function confirmRestore() {
   const target=restoreTarget
   if(!target||lock.current) return
   lock.current='restore'
   setBusy('restore')
   setRestoreError(null)
   try {
    const filePath=target.kind==='file'?target.path:undefined
    await restoreSnapshot(target.snapshot.id,filePath)
    if(alive.alive) {
     setRestoreTarget(null)
     setRestoreError(null)
     setTab('current')
     setHistoryResetNonce(value=>value+1)
     requestSequence.current+=1
     if(target.kind==='file') {
      setCurrentRequest({seq:requestSequence.current,kind:'file',path:target.path,label:target.title||target.path})
      showToast('已恢复文件：'+(target.title||target.path))
     } else {
      setCurrentRequest({seq:requestSequence.current,kind:'list'})
      showToast('已恢复全部记忆')
     }
    }
    await Promise.all([refreshSpace(),refreshSnapshots()])
   } catch (err) {
    if(alive.alive) setRestoreError(err)
   } finally {
    lock.current=''
    if(alive.alive) setBusy('')
   }
  }

  function openClearConfirm() {
   if(lock.current) return
   setClearError(null)
   setClearAcknowledged(false)
   setClearOpen(true)
  }

  function cancelClearConfirm() {
   if(lock.current==='clear') return
   setClearOpen(false)
   setClearAcknowledged(false)
   setClearError(null)
  }

  async function confirmClear() {
   if(!clearOpen||!clearAcknowledged||lock.current) return
   lock.current='clear'
   setBusy('clear')
   setClearError(null)
   try {
    await api('clear')
    if(alive.alive) {
     setClearOpen(false)
     setClearAcknowledged(false)
     setTab('current')
     setHistoryResetNonce(value=>value+1)
     requestSequence.current+=1
     setCurrentRequest({seq:requestSequence.current,kind:'list'})
     setSnapshots({status:'done',items:[],error:null})
     showToast('已清空全部记忆')
    }
    await Promise.all([refreshSpace(),refreshSnapshots()])
   } catch (err) {
    if(alive.alive) setClearError(err)
   } finally {
    lock.current=''
    if(alive.alive) setBusy('')
   }
  }

  function changeTab(next) {
   if(next!==tab) setTab(next)
  }

  function retrySpace() {
   if(space) return refreshSpace()
   setSpaceNonce(value=>value+1)
   return undefined
  }

  const clearDescription=CLEAR_DESCRIPTION+(clearError?' 上次操作失败：'+errorText(clearError):'')
  const restoreIsFile=!!(restoreTarget&&restoreTarget.kind==='file')
  const restoreTitle=restoreIsFile?'恢复此文件':'恢复全部记忆'
  const restoreConfirmLabel=restoreIsFile?'确认恢复此文件':'确认恢复全部记忆'
  const switchDescription=!space
   ? (spaceError?'长期记忆状态暂时无法读取。':'正在读取长期记忆状态…')
   : displayedEnabled
    ? '记忆已开启：模型会在对话中按需读取和更新记忆。'
    : '已停止注入记忆，并撤销插件追加的目录授权。'

  function renderRestoreBody() {
   if(!restoreTarget) return null
   const snapshot=restoreTarget.snapshot
   const fileCount=snapshot&&Array.isArray(snapshot.files)?snapshot.files.length:0
   return h('div',{className:'mt-modal-body'},
    h('dl',{className:'mt-confirm-facts'},
     h('div',{className:'mt-fact'},
      h('dt',null,'文件'),
      h('dd',null,restoreIsFile
       ? h('span',null,h('span',{className:'mt-fact-name'},restoreTarget.title||basename(restoreTarget.path)||restoreTarget.path),h('span',{className:'mt-fact-path'},restoreTarget.path))
       : '全部记忆文件'+(fileCount?'（'+fileCount+' 个）':''))
     ),
     h('div',{className:'mt-fact'},h('dt',null,'快照时间'),h('dd',null,formatLocalDateTime(snapshot.createdAt))),
     h('div',{className:'mt-fact'},
      h('dt',null,'恢复范围'),
      h('dd',null,restoreIsFile?'只恢复这个文件，其他记忆文件保持不变。':'整库将回到该时点的全部记忆，此后新增的记忆会从当前库移除。')
     )
    ),
    h('p',{className:'mt-inline-note'},'恢复前若当前记忆有变化，会先保存快照；保存失败时不会执行恢复。'),
    busy==='restore'&&h(InlineLoading,{label:'正在恢复记忆…'}),
    restoreError&&h(ErrorBanner,{error:restoreError,onRetry:confirmRestore})
   )
  }

  return h('section',{className:'mt-root',ref:rootRef,'aria-label':'Memory Together 设置','aria-busy':!!(busy||loadingInitial)},h('style',null,css),
   h('div',{className:'mt-shell'},
    h('header',{className:'mt-head'},
     h('div',{className:'mt-brand'},
      h('span',{className:'mt-mark'},h(Icon,{name:'book',size:24})),
      h('div',null,h('h1',{className:'mt-title'},'Memory Together'),h('p',{className:'mt-sub'},'个人长期记忆设置'))
     )
    ),
    h('section',{className:'mt-panel mt-toggle-row','aria-labelledby':'mt-toggle-title'},
     h('div',{className:'mt-control-copy'},
      h('h2',{className:'mt-section-title',id:'mt-toggle-title'},'长期记忆'),
      h('p',{className:'mt-control-desc',id:'mt-toggle-desc'},switchDescription)
     ),
     h('div',{className:'mt-switch-control'},
      h('span',{className:'mt-switch-state'},space?(displayedEnabled?'已开启':'已关闭'):'读取中'),
      h(Switch,{
       checked:displayedEnabled,
       onChange:next=>toggleMemory(next),
       label:'记忆总开关',
       describedBy:'mt-toggle-desc',
       disabled:!space||busyAny||loadingInitial
      })
     )
    ),
    toggleError&&h(ErrorBanner,{error:toggleError.error,onRetry:retryToggle,onDismiss:()=>setToggleError(null)}),
    spaceError&&h(ErrorBanner,{error:spaceError,onRetry:retrySpace}),
    space&&space.stateError&&h('div',{className:'mt-notice',role:'alert'},'开关配置无法读取，长期记忆已暂停。可重新开启以保存设置。'),
    space&&space.memoryError&&h('div',{className:'mt-notice',role:'alert'},'当前主题格式异常，无法读取记忆。可在历史快照中恢复，或修复文件后重试。',h(Button,{onClick:retrySpace},'重试')),
    space&&!displayedEnabled&&h('div',{className:'mt-notice',role:'status'},MEMORY_OFF_NOTICE),
    h(SegmentedTabs,{
     items:MEMORY_TABS,
     value:tab,
     onChange:changeTab,
     label:'Memory Together 记忆视图',
     className:'mt-tabs'
    }),
    busy==='toggle'&&h('div',{className:'mt-inline-loading mt-busy',role:'status'},h('span',{className:'mt-spinner','aria-hidden':'true'}),h('span',null,'正在保存长期记忆设置…')),
    h('div',{id:'mt-panel-current',role:'tabpanel','aria-labelledby':'mt-tab-current',hidden:tab!=='current'},
     h(CurrentMemory,{space:space,spaceError:spaceError,onRetrySpace:retrySpace,rootRef:rootRef,request:currentRequest,requestFocus:requestFocus,active:tab==='current'})
    ),
    h('div',{id:'mt-panel-history',role:'tabpanel','aria-labelledby':'mt-tab-history',hidden:tab!=='history'},
     h(HistoryView,{snapshots:snapshots,onRetrySnapshots:()=>setSnapshotsNonce(value=>value+1),rootRef:rootRef,requestFocus:requestFocus,resetNonce:historyResetNonce,busyAny:busyAny,onRequestRestoreFile:openRestoreFile,onRequestRestoreAll:openRestoreAll,active:tab==='history'})
    ),
    h('section',{className:'mt-danger-zone','aria-labelledby':'mt-clear-title'},
     h('div',{className:'mt-danger-copy'},
      h('h2',{className:'mt-section-title',id:'mt-clear-title'},'清空全部记忆'),
      h('p',{className:'mt-section-note'},'永久删除全部记忆和历史快照，九类主题恢复为空白，开关不变。')
     ),
     h(Button,{type:'button',variant:'outline',className:'mt-danger-outline',icon:h(Icon,{name:'trash',size:15}),disabled:busyAny,onClick:openClearConfirm},'清空全部记忆')
    ),
    h(RiskConfirmation,{
     open:clearOpen,
     title:'清空全部记忆',
     description:clearDescription,
     acknowledgeLabel:'我了解此操作无法撤销',
     cancelLabel:'取消',
     closeLabel:'关闭',
     confirmLabel:'确认清空',
     acknowledged:clearAcknowledged,
     disabled:busy==='clear',
     onAcknowledgedChange:setClearAcknowledged,
     onCancel:cancelClearConfirm,
     onConfirm:confirmClear
    }),
    h(Modal,{
     open:!!restoreTarget,
     onClose:closeRestoreModal,
     title:restoreTitle,
     tone:'warning',
     closeLabel:'关闭',
     footer:h('div',{className:'mt-modal-actions'},
      h(Button,{type:'button',variant:'outline',disabled:busy==='restore',onClick:closeRestoreModal},'取消'),
      h(Button,{type:'button',variant:'primary',disabled:busy==='restore',onClick:confirmRestore},restoreConfirmLabel)
     )
    },renderRestoreBody()),
    toast&&h(Toast,{
     key:toast.seq,
     text:toast.text,
     tone:toast.tone,
     onDone:()=>{if(alive.alive)setToast(current=>current&&current.seq===toast.seq?null:current)}
    })
   )
  )
 }

 return {inject:['slots'],apply(ctx){
  const mount=()=>ctx.slots.inject('settings.section',()=>ctx.slots.register({name:'settings.section', id:'memory-together', order:15, label:()=> 'Memory Together'}, Page))
  return typeof ctx.effect==='function'?ctx.effect(mount):mount()
 }}
}})
