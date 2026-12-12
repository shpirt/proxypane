'use strict';

/* Inline SVG icons for ProxyPane HarmonyOS 7.0 prototype */
const ICONS = {
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>',
  nodes: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
  profiles: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="4" width="16" height="16" rx="3.2"/><path d="M8 9h8M8 13h8M8 17h5"/></svg>',
  settings: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.09a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.09a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
  chevronRight: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>',
  chevronDown: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>',
  chevronUp: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m18 15-6-6-6 6"/></svg>',
  back: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>',
  search: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.8-3.8"/></svg>',
  sort: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M7 12h10M10 18h4"/></svg>',
  gauge: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 14l4-4"/><path d="M5.6 18.4a9 9 0 1 1 12.8 0"/></svg>',
  collapseAll: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m7 4 5 5 5-5"/><path d="m7 20 5-5 5 5"/></svg>',
  expandAll: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m7 9 5-5 5 5"/><path d="m7 15 5 5 5-5"/></svg>',
  refresh: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><path d="M21 3v6h-6"/></svg>',
  more: '<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="1.75"/><circle cx="12" cy="12" r="1.75"/><circle cx="19" cy="12" r="1.75"/></svg>',
  plus: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  paste: '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/></svg>',
  check: '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
  close: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  signal: '<svg width="15" height="12" viewBox="0 0 16 12" fill="currentColor"><rect x="0.5" y="8" width="2.5" height="3.5" rx="0.8"/><rect x="4.5" y="5.5" width="2.5" height="6" rx="0.8"/><rect x="8.5" y="3" width="2.5" height="8.5" rx="0.8"/><rect x="12.5" y="0.5" width="2.5" height="11" rx="0.8"/></svg>',
  battery: '<svg width="23" height="12" viewBox="0 0 24 12" fill="none"><rect x="0.7" y="1" width="20" height="10" rx="2.6" stroke="currentColor" stroke-width="1.3"/><rect x="2.5" y="2.8" width="15.5" height="6.4" rx="1.2" fill="currentColor"/><path d="M22 4.2v3.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
  shieldMark: '<svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.5 4.5 5.8v5.6c0 5.1 3.2 9.4 7.5 10.6 4.3-1.2 7.5-5.5 7.5-10.6V5.8L12 2.5z"/><path d="m9.2 12.2 2 2 3.8-4"/></svg>'
};


const $=id=>document.getElementById(id),dev=$('device'),surface=$('surface'),tabs=$('tabs'),veil=$('veil')
const paths={warning:'M10.27 4.3a2 2 0 0 1 3.46 0l8.15 14.1a1.78 1.78 0 0 1-1.54 2.66H3.66a1.78 1.78 0 0 1-1.54-2.66ZM12 9v4.5m0 3.3v.1',power:'M12 2v10 M6.5 5.5a9 9 0 1 0 11 0',apps:'M4 3h5q1 0 1 1v5q0 1-1 1H4q-1 0-1-1V4q0-1 1-1 M15 3h5q1 0 1 1v5q0 1-1 1h-5q-1 0-1-1V4q0-1 1-1 M4 14h5q1 0 1 1v5q0 1-1 1H4q-1 0-1-1v-5q0-1 1-1 M15 14h5q1 0 1 1v5q0 1-1 1h-5q-1 0-1-1v-5q0-1 1-1',chain:'M8 10l-3 3a4.25 4.25 0 1 0 6 6l3-3m2-2 3-3a4.25 4.25 0 1 0-6-6l-3 3m-1 7 6-6',diag:'M9 3H6q-2 0-2 2v14q0 2 2 2h12q2 0 2-2V5q0-2-2-2h-3M9 2h6v4H9zM7 14h2l2-4 2 7 2-4h2'}
for(const k in paths)ICONS[k]='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="'+paths[k]+'"/></svg>'
ICONS.profiles='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 2.5h9l5 5V20q0 1.5-1.5 1.5h-12Q4 21.5 4 20V4q0-1.5 1-1.5ZM14 3v5h5M8 12h4M8 16h7"/></svg>'
const I=k=>ICONS[k],arrow=I('chevronRight').replace('<svg','<svg class="arrow"')
const btn=(a,t,c='',label='')=>'<button data-a="'+a+'" class="'+c+'"'+(label?' title="'+label+'" aria-label="'+label+'"':'')+'>'+t+'</button>'
const circle=(a,i,label)=>btn(a,I(i),'circle',label)
const row=(a,label,val='',c='')=>btn(a,'<span class="ellipsis">'+label+'</span><span class="value">'+val+arrow+'</span>','row '+c)
const line=(label,val)=>'<div class="row"><span>'+label+'</span><span class="value">'+val+'</span></div>'
const box=(s,c='')=>'<div class="box '+c+'">'+s+'</div>'
const seg=(a,options,sel)=>'<div class="segment">'+options.map((op,i)=>'<button aria-pressed="'+(sel===i)+'" data-a="'+a+':'+i+'">'+op+'</button>').join('')+'</div>'
const section=(t,body)=>'<div><div class="sectiontitle">'+t+'</div>'+box(body)+'</div>'
const bar=(title,right='',back=false)=>'<div class="bar">'+(back?circle('back','back','返回'):'')+'<h1>'+title+'</h1>'+right+'</div>'
const toggle=on=>'<span class="toggle '+(on?'on':'')+'"><i></i></span>'
const searchBox=(msg)=>'<div class="searchbox">'+I('search')+'<input type="search" id="search" autocomplete="off" aria-label="'+msg+'" placeholder="'+msg+'"></div>'
const names={home:'首页',nodes:'节点',profiles:'配置',settings:'设置'}
const sizes={wide:[1280,800],mid:[800,1180],small:[390,844]}
const baseGroups=['默认代理','流媒体','云服务','工作','即时通讯','其他流量','文档协作','视频会议','音乐','软件更新','社交媒体','电子邮件','网络存储','开发工具','新闻资讯','地图','购物','在线课程','图片资源','游戏']
const allGroups=baseGroups.concat(Array.from({length:30},(_,i)=>'自定义策略组 '+(i+21)))
let groups=allGroups.slice(0,20)
const areas=['香港','东京','新加坡','首尔','台北','洛杉矶','法兰克福','伦敦','悉尼','巴黎']
const nodes=Array.from({length:30},(_,i)=>areas[Math.floor(i/3)]+' 0'+(i%3+1))
nodes[11]='首尔 03 · 高速线路 · 多设备专用'
nodes[15]='洛杉矶 01 · 家庭宽带 · 备用线路'
const times=[32,41,37,58,62,66,76,82,94,70,75,86,54,59,65,167,181,188,214,221,235,226,252,249,182,189,201,245,238,264]
const profiles=[['日常订阅','订阅',30,'今天 08:45',24,'12 月 31 日'],['备用线路','订阅',12,'昨天 21:10'],['工作配置','本地文件',8,'12 月 8 日']]
const modes=['跟随配置','全部应用','绕过以下应用','仅代理以下应用']
const dns=['跟随配置','优先 IPv4','仅 IPv4','优先 IPv6','仅 IPv6']
profiles[0].hasBackup=true
const seedProfiles=profiles.map(p=>p.slice())
const defaults=()=>({records:sampleRecords(),readState:'',channel:0,order:0,oldLayout:false,paused:false,theme:0,probeChoice:0,probeURL:'',custom:false,chosen:[builtIn[0][2],builtIn[1][2]],category:0,exitNode:0,size:'wide',page:'home',state:'on',big:false,dark:false,mode:0,group:0,picks:allGroups.map((_,i)=>[0,3,6,1,3,2][i]??(i%6)),open:{0:true,1:true},searchOpen:{},nodeAnchor:null,selected:0,running:0,apps:0,dns:0,layer:'',diag:false,search:false,keyword:'',sorted:false,filter:0,follow:true,refresh:true,previous:'settings',openRuns:{0:true},timeline:null,runStart:0,now:49*60+54,tech:false,lifeCleared:false,diagTop:0,readingTop:0,probe:-1,update:-1,fail:-1,sample:false,invalid:false})

const glyph=d=>'<svg viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" fill="none"><path d="'+d+'"/></svg>'
ICONS.pause=glyph('M8 5v14M16 5v14')
ICONS.play=glyph('M6 4l14 8-14 8Z')
ICONS.copy=glyph('M9 7h10q2 0 2 2v10q0 2-2 2H9q-2 0-2-2V9q0-2 2-2ZM16 4V3H5Q3 3 3 5v11h1')
const quote=v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;')
const branch=(id,label,content)=>'<span class="menuAnchor">'+id.replace('<button ','<button aria-haspopup="menu" aria-expanded="false" ')+'<div class="pop" role="menu" aria-label="'+label+'" hidden>'+content+'</div></span>'
const pickRow=(a,name,detail='',end='')=>btn(a,'<span class="optionText"><strong>'+name+'</strong>'+(detail?'<span class="mini">'+detail+'</span>':'')+'</span>'+end,'row')
const tick=yes=>yes?'<span class="checkMark">'+I('check')+'</span>':''
const radio=active=>'<span class="bullet '+(active?'current':'')+'"></span>'
const infoRow=(label,val,copy=false)=>'<div class="kv"><span class="k">'+label+'</span>'+(copy?btn('copySample',val+I('copy'),'v','复制'+label):'<span class="v">'+val+'</span>')+'</div>'
const confirmSheet=(title,desc,a,label)=>dialog(title,'<p class="confirm subtle">'+desc+'</p><div class="confirmBtns">'+btn('close','取消','pill')+btn(a,label,'pill bad')+'</div>')
const emptyBox=(title,desc,button='',icon='search')=>box(I(icon)+'<h2>'+title+'</h2><p class="subtle">'+desc+'</p>'+button,'emptyCard')
const clockText=sec=>[8+Math.floor(sec/3600),Math.floor(sec/60)%60,sec%60].map(n=>String(n).padStart(2,'0')).join(':')
function units(v){
 if(!v)return '0 B'
 const i=Math.min(3,Math.floor(Math.log(v)/Math.log(1024))),n=v/1024**i
 return n.toFixed(i&&n<100?1:0)+' '+['B','KB','MB','GB'][i]
}
const elapsed=n=>n<60?n+'s':Math.floor(n/60)+'m '+(n%60)+'s'
const sampleRecords=()=>[
 ['cdn.example',1,0,0,513,17650,1600,1475100],
 ['media.example',4,1,8,3200,1452000,99098,43104124],
 ['docs.example',12,0,-1,0,0,13122,95295],
 ['api.example',27,1,1,236,12785,13579,365400],
 ['images.example',51,0,0,0,0,2530,3513236],
 ['static.files.example',127,0,3,0,3120,12536,4853901],
 ['',202,1,-1,521,205,4839,2843],
 ['storage.sync.cloud.example',454,0,6,29952,0,5379824,259004],
 ['mail.example',81,0,1,0,0,1324,13046,11],
 ['updates.example',233,0,-2,0,0,0,0,2]
].map(([domain,age,udp,node,up,down,tx,rx,len],id)=>({
 id,domain,age,udp,node,up,down,tx,rx,len:len??null,
 address:'192.0.2.'+(21+id)+':'+(id===6?'53':'443'),
 outbound:node===-1?'direct':node===-2?'reject':nodes[node],
 rule:node===-1?'domain_suffix=.example':node===-2?'rule_set=block':id===1?'rule_set=media':'final',
 route:node<0?'':id===1?'流媒体':id===7?'云服务':'默认代理'
}))
const activeRecords=()=>s.records.filter(r=>r.len===null)
const countActive=()=>activeRecords().length
const countEnded=()=>s.records.length-countActive()
const totals=r=>'↑ '+units(r.tx)+' · ↓ '+units(r.rx)
const speed=(r,full=false)=>[(r.up||full)?'↑ '+units(r.up)+'/s':'',(r.down||full)?'↓ '+units(r.down)+'/s':''].filter(Boolean).join(' · ')||'空闲'
const currentSec=49*60+54
function connItems(){
 if(s.readState==='failed')return emptyBox('暂时无法加载连接','请稍后再试',btn('retryRead','重试','pill primary'),'warning').replace('<svg ','<svg class="warning" ')
 const q=s.keyword.trim().toLowerCase()
 const records=s.records.filter(r=>(s.channel===2||(s.channel===0)===(r.len===null))&&[r.domain,r.address,r.outbound,r.rule,r.route].join(' ').toLowerCase().includes(q))
 const score=r=>s.order===1?r.up+r.down:s.order===2?r.tx+r.rx:0
 records.sort((a,b)=>score(b)-score(a)||a.age-b.age||a.id-b.id)
 if(!records.length)return emptyBox(q?'没有匹配的连接':'当前分类暂无记录',q?'可尝试其它域名、节点或清空搜索':'新的网络请求建立后会自动出现在此列表中',q?btn('connSearch','清空搜索','pill'):'')
 return '<div class="connlist">'+records.map(r=>{
 const active=r.len===null,rate=active?speed(r):clockText(s.now-r.age)
 const first='<span class="ctitle"><i class="dot '+(active?'':'off')+'"></i><strong class="ellipsis">'+(r.domain||r.address)+'</strong><span class="'+(!active||rate==='空闲'?'mini':'cspeed')+'">'+rate+'</span></span>'
 const meta=(r.udp?'UDP':'TCP')+' · <span class="'+(r.node===-2?'bad':'')+'">'+r.outbound+'</span> · '+elapsed(r.len??r.age)
 const second='<span class="cmeta"><span class="ellipsis">'+meta+'</span><span class="totals">'+totals(r)+'</span></span>'
 const remove=active?'<button class="disconnect" data-a="disconnect:'+r.id+'" tabindex="-1">断开</button>':''
 return '<div class="connitem">'+btn('record:'+r.id,first+second,'conncard')+remove+'</div>'
 }).join('')+'</div>'
}
function fitRecords(){
 if(s.page!=='connections'||s.oldLayout)return
 for(const item of surface.querySelectorAll('.conncard')){
 const labels=[...item.querySelectorAll('.ellipsis')]
 if(labels.some(n=>n.scrollWidth>n.clientWidth+1))item.classList.add('tall')
 }
}
function connectionsPage(){
 const unsupported=s.readState==='unavailable',failed=s.readState==='failed',stale=s.readState==='stale'
 const disabled=on()&&!unsupported?'':' disabled'
 const tool=(a,i,label,mark=false)=>'<button class="circle '+(mark?'marked':'')+'" aria-label="'+label+'" title="'+label+'" data-a="'+a+'"'+disabled+'>'+I(i)+'</button>'
 const opts='<div class="mini">排序方式</div>'+['最新建立','实时速率','总流量'].map((name,i)=>btn('connSort:'+i,name+tick(i===s.order))).join('')+'<hr>'+(s.channel!==1?'<button class="bad" data-a="disconnectAll" '+(countActive()&&!failed&&!stale?'':'disabled')+'>断开全部连接</button>':'')+(s.channel!==0?'<button data-a="removeEnded" '+(countEnded()&&!failed?'':'disabled')+'>清空已关闭记录</button>':'')
 const paused=on()&&!unsupported&&s.paused
 const buttons=tool('connSearch','search','搜索连接',s.search)+tool('pauseConn',paused?'play':'pause',paused?'恢复刷新':'暂停刷新',paused)+branch(tool('connMenu','more','连接操作',s.order!==0),'连接操作',opts)
 const head=bar('连接',buttons,true)
 if(!on())return head+'<div class="body">'+emptyBox('暂无活跃连接','连接 VPN 后，实时请求与出站记录将显示在这里',btn('tab:home','返回首页','pill primary'),'chain')+'</div>'
 if(unsupported)return head+'<div class="body">'+emptyBox('当前内核版本暂不支持连接管理','当前无法追踪和断开单条连接。',btn('tab:home','返回首页','pill primary'),'chain')+'</div>'
 const segments=seg('channel',['活跃 '+(failed?0:countActive()),'已关闭 '+(failed?0:countEnded()),'全部 '+(failed?0:s.records.length)],s.channel)
 const notice=stale?'<div class="staleBar" role="status"><div>'+(s.oldLayout?'':I('warning'))+'<span>'+(s.oldLayout?'暂时无法更新，显示上次的连接记录':'刷新失败，显示上次记录')+'</span>'+btn('retryRead','重试')+'</div></div>':''
 return head+'<div class="connectTools"><div class="connTop">'+segments+'</div>'+(s.search?searchBox('搜索域名、节点或规则'):'')+'</div><div id="connectionRows" class="body">'+connItems()+'</div>'+notice
}
function detailSheet(){
 const r=s.records.find(v=>v.id===s.record)
 if(!r)return ''
 const active=r.len===null
 const details=infoRow('状态',active?'<span class="good">活跃</span>':'已关闭')+infoRow('建立时间',clockText(s.now-r.age)+' · '+elapsed(r.len??r.age))+(active?'':infoRow('关闭时间',clockText(s.now-r.age+r.len)))+infoRow('累计流量',totals(r))+(active?infoRow('实时速率',speed(r,true)):'')
 const route=(r.domain?infoRow('域名',r.domain,true):'')+infoRow('目标地址',r.address,true)+infoRow('来源地址','192.0.2.5:'+(53412+r.id))+infoRow('传输协议',(r.udp?'UDP':'TCP')+' · IPv4 · '+(r.id===6?'DNS':r.udp?'QUIC':'TLS'))+infoRow('入站','tun/tun-in')+infoRow('命中规则',r.rule,true)+infoRow('出站链',(r.route?r.route+' → ':'')+r.outbound)
 return dialog('连接详情',box(details)+box(route)+(active?btn('disconnect:'+r.id,'断开此连接','pill submit'):'')).replace('class="sheet"','class="sheet connDetail"')
}
function finishRecord(r){r.len=r.age;r.up=0;r.down=0}
function manageConn(a,i){
 if(a==='retryRead'){s.readState='';screen(true);return true}
 if(a==='connSearch'){s.search=!s.search;s.keyword='';screen(true);$('search')?.focus();return true}
 if(a==='channel'){s.channel=i;screen();return true}
 if(a==='record'){s.record=i;s.layer='record'}
 else if(a==='pauseConn'){
  s.paused=!s.paused
  const keyboard=document.activeElement?.matches('[data-a="pauseConn"]:focus-visible')
  screen(true)
  if(keyboard)$('surface').querySelector('[data-a="pauseConn"]').focus({preventScroll:true})
  notify(s.paused?'已暂停刷新':'已恢复实时刷新')
  return true
 }
 else if(a==='connSort')s.order=i
 else if(a==='disconnectAll')s.layer='disconnectAll'
 else if(a==='removeEnded')s.records=activeRecords()
 else if(a==='disconnect'){const r=s.records.find(r=>r.id===i);if(r&&r.len===null)finishRecord(r);s.layer=''}
 else if(a==='endAll'){activeRecords().forEach(finishRecord);s.layer=''}
 else return false
 screen(true);return true
}


const builtIn=[["社交","微信","com.tencent.wechat"],["社交","QQ","com.tencent.mqq"],["社交","小红书","com.xingin.xhs_hos"],["社交","微博","com.sina.weibo.stage"],["社交","知乎","com.zhihu.hmos"],["社交","豆瓣","com.douban.frodo.hm"],["社交","贴吧","com.baidu.tieba.hm"],["支付银行","支付宝","com.alipay.mobile.client"],["支付银行","云闪付","com.unionpay.hmos.wallet"],["支付银行","招商银行","cmb.pb.hmos"],["支付银行","中国工商银行","com.icbc.harmonyclient"],["支付银行","中国建设银行","com.ccb.harmony"],["支付银行","中国银行","com.boc.harmony"],["支付银行","中国农业银行","com.abchina.harmony"],["影音","哔哩哔哩","tv.danmaku.bilibilihm"],["影音","抖音","com.ss.hm.ugc.aweme"],["影音","快手","com.kuaishou.hmapp"],["影音","爱奇艺","com.qiyi.video.hmos"],["影音","腾讯视频","com.tencent.videohm"],["影音","优酷","com.youku.hmapp"],["影音","QQ 音乐","com.tencent.hm.qqmusic"],["影音","网易云音乐","com.netease.cloudmusic.hm"],["购物出行","淘宝","com.taobao.taobao4hmos"],["购物出行","京东","com.jd.hm.mall"],["购物出行","拼多多","com.xunmeng.pinduoduo.hos"],["购物出行","美团","com.sankuai.hmeituan"],["购物出行","饿了么","me.ele.hmos"],["购物出行","高德地图","com.amap.hmapp"],["购物出行","滴滴出行","com.sdu.didi.hmos"],["购物出行","铁路 12306","com.MobileTicket.hmos"],["办公网盘","飞书","com.ss.feishu.hm"],["办公网盘","钉钉","com.alibaba.dingtalk.hmos"],["办公网盘","企业微信","com.tencent.wework.hmos"],["办公网盘","WPS Office","cn.wps.moffice_eng.hm"],["办公网盘","百度网盘","com.baidu.hm.netdisk"],["办公网盘","阿里云盘","com.alicloud.databox.hm"],["系统工具","华为浏览器","com.huawei.hmos.browser"],["系统工具","华为应用市场","com.huawei.hmsapp.appgallery"],["系统工具","华为钱包","com.huawei.hmos.wallet"],["系统工具","花瓣地图","com.huawei.hmos.maps.app"]]
const cats=['全部',...new Set(builtIn.map(c=>c[0]))]
const appHelp=['沿用配置文件中的 include_package / exclude_package','所有应用均通过 VPN 代理','列表内应用直连，其余应用走 VPN','仅列表内应用走 VPN，其余直连']
const themeNames=['跟随系统','浅色','深色']
const probeNames=['gstatic','Cloudflare','自定义']
const dnsNotes=['按当前配置文件中的规则解析域名','同时支持双栈时优先连接 IPv4 地址','只使用 IPv4 地址','同时支持双栈时优先连接 IPv6 地址','只使用 IPv6 地址']
function appPage(){
 const options=modes.map((mode,i)=>pickRow('scope:'+i,mode,appHelp[i],tick(s.apps===i))).join('')
 const custom=s.apps>=2
 const hint=(custom&&!s.chosen.length?'名单为空，当前所有应用都会走 VPN。':'修改会自动保存。')+(on()?'已连接，退出本页时修改将通过短暂重连生效。':'')
 const add=box(pickRow('catalog','从常见应用选择','按类别浏览内置应用目录',arrow)+pickRow('manual','手动添加包名','输入或批量粘贴 HarmonyOS 应用包名',arrow))
 const heading='<div class="between splitHint"><h3>已选应用 <span class="mini">'+s.chosen.length+' / 256</span></h3>'+(s.chosen.length?btn('clearApps','清空','link'):'')+'</div>'
 const chosen=box(s.chosen.map((id,i)=>pickRow('removeApp:'+i,quote(builtIn.find(c=>c[2]===id)?.[1]||'手动添加'),quote(id),I('close'))).join(''))
 return bar('分应用代理','',true)+'<div class="body"><div class="stack">'+box(options)+'<div class="scopeNotice'+(custom&&!s.chosen.length?' warning':'')+'">'+hint+'</div>'+(custom?add+'<div>'+heading+(s.chosen.length?chosen:'<div class="empty">尚未添加应用</div>')+'</div>':'')+'</div></div>'
}
function catalogGroup(){
 return builtIn.filter(c=>(!s.category||c[0]===cats[s.category])&&(c[1]+' '+c[2]).toLowerCase().includes(s.keyword.trim().toLowerCase()))
}
function catalogRows(){
 const items=catalogGroup(),all=items.length&&items.every(c=>s.chosen.includes(c[2]))
 return '<div class="between splitHint"><span class="subtle">已选 '+s.chosen.length+' / 256</span>'+(items.length?btn('batchApps',all?'取消当前组':'全选当前','link'):'')+'</div>'+(!items.length?'<div class="empty">未找到匹配应用，可返回上一页手动添加包名</div>':box(items.map(c=>{
 const checked=s.chosen.includes(c[2]);return pickRow('catalogApp:'+builtIn.indexOf(c),c[1],c[2],'<span class="mark '+(checked?'active':'')+'">'+(checked?I('check'):'')+'</span>')
 }).join('')))
}
function catalogPage(){
 return bar('选择常见应用','',true)+'<div class="connectTools catalogControls">'+searchBox('搜索应用名称或包名')+'<div class="categories">'+cats.map((name,i)=>btn('category:'+i,name,s.category===i?'active':'')).join('')+'</div></div><div class="body" id="directory">'+catalogRows()+'</div>'
}
function aboutPage(){
 const facts=[['应用性质','独立开源客户端，与上游内核项目无官方关联或背书，不提供任何内置节点或付费代理服务。'],['数据与隐私','订阅链接与配置文件仅加密保存在本机，导出诊断默认脱敏。'],['开源许可','GNU GPL-3.0-or-later，随发布包提供第三方组件清单（SPDX SBOM）与对应源码。']]
 const brand='<div class="aboutBrand"><div class="appLogo"><img src="../../../apps/harmony/AppScope/resources/base/media/background.png" alt=""><img src="../../../apps/harmony/AppScope/resources/base/media/foreground.png" alt=""></div><h2>ProxyPane</h2><span class="subtle">版本 0.1.3</span></div>'
 const rows=facts.map(([label,desc])=>'<div class="row"><span class="optionText"><strong>'+label+'</strong><span class="mini">'+desc+'</span></span></div>').join('')
 return bar('关于','',true)+'<div class="body"><div class="stack aboutBody">'+brand+box(rows+line('代理内核','sing-box')+pickRow('systemSource','项目源码','https://github.com/shpirt/proxypane',arrow))+'</div></div>'
}
function moreSettings(k){
 if(k==='emptyList')return confirmSheet('清空应用名单？','名单为空时，所有应用都会走 VPN。可以重新添加应用或更换代理范围。','confirmEmpty','清空名单')
 if(k==='dns')return dialog('DNS 解析',dns.map((x,i)=>pickRow('set:'+i,i?x:'默认（跟随配置）',dnsNotes[i],tick(s.dns===i))).join('')+'<p class="secondaryNote">修改 DNS 解析策略后将短暂重连以生效</p>')
 if(k==='theme')return dialog('深色模式',themeNames.map((name,i)=>btn('themeMode:'+i,name+tick(s.theme===i),'row')).join(''))
 if(k==='notify')return dialog('状态栏与通知',line('系统通知权限','已开启')+'<p class="secondaryNote">开启后，连接期间将在系统通知栏展示运行状态。若之前拒绝过授权，将前往系统通知设置。</p>'+btn('systemNotify','前往系统通知设置','pill submit primary'))
 if(k==='probe')return dialog('延迟测速地址',pickRow('probeOpt:0','默认测速地址 (gstatic)','https://www.gstatic.com/generate_204',tick(!s.custom&&s.probeChoice===0))+pickRow('probeOpt:1','Cloudflare','https://cp.cloudflare.com/generate_204',tick(!s.custom&&s.probeChoice===1))+pickRow('probeOpt:2','自定义',s.probeChoice===2?quote(s.probeURL):'输入自定义 HTTPS 测速地址',tick(s.custom))+(s.custom?'<div class="field"><input type="text" autocomplete="off" id="probeText" aria-label="自定义测速地址" aria-describedby="probeHint" placeholder="https://…" value="'+quote(s.probeURL)+'"></div><p class="mini help" id="probeHint">预览不会发起网络请求</p>'+btn('saveProbe','保存','pill submit primary'):''))
 if(k==='manual')return dialog('手动添加包名','<div class="field"><textarea id="bundles" aria-label="应用包名" aria-describedby="manualHint" placeholder="每行一个应用包名，也可以用空格分隔&#10;com.example.reader"></textarea></div><p class="mini help" id="manualHint">仅用于预览，可输入示例包名</p>'+btn('submitBundles','添加至列表','pill primary submit'))
 return ''
}
function toggleBundle(id,add){if(add){if(!s.chosen.includes(id)&&s.chosen.length<256)s.chosen.push(id)}else s.chosen=s.chosen.filter(name=>name!==id)}
function useSettings(a,i){
 if(a==='scope')s.apps=i
 else if(a==='catalog'){s.category=0;navigate('catalog');return true}
 else if(a==='manual'||a==='notify')s.layer=a
 else if(a==='probe'){s.layer='probe';s.custom=s.probeChoice===2}
 else if(a==='probeOpt'){if(i===2)s.custom=true;else {s.probeChoice=i;s.layer=''}}
 else if(a==='saveProbe'){
 const val=$('probeText').value.trim()
 let valid=false;try{const u=new URL(val);valid=u.protocol==='https:'&&!u.username&&!u.password}catch{}
 if(!valid){$('probeHint').textContent='请填写不含账号密码的 HTTPS 地址';$('probeHint').classList.add('bad');return true}
 s.probeURL=val;s.probeChoice=2;s.layer=''
 }
 else if(a==='systemSource'||a==='systemNotify'){notify(a==='systemSource'?'预览不打开外部网站':'预览不更改系统权限');return true}
 else if(a==='themeMode'){s.theme=i;s.dark=i===2;s.layer=''}
 else if(a==='category'){s.category=i;$('directory').scrollTop=0;document.querySelectorAll('.categories button').forEach((b,j)=>b.classList.toggle('active',j===i));$('directory').innerHTML=catalogRows();return true}
 else if(a==='batchApps'||a==='catalogApp'){
 const items=a==='batchApps'?catalogGroup():[builtIn[i]]
 const add=!items.every(c=>s.chosen.includes(c[2]))
 if(add&&new Set([...s.chosen,...items.map(c=>c[2])]).size>256){notify('最多选择 256 个应用，请先移除部分应用');return true}
 items.forEach(c=>toggleBundle(c[2],add));$('directory').innerHTML=catalogRows();return true
 }
 else if(a==='clearApps'||(a==='removeApp'&&s.chosen.length===1)){s.layer='emptyList'}
 else if(a==='confirmEmpty'){s.chosen=[];s.layer=''}
 else if(a==='removeApp')s.chosen.splice(i,1)
 else if(a==='submitBundles'){
 const ids=$('bundles').value.trim().split(/[\s,，]+/).filter(Boolean)
 if(!ids.length||ids.some(x=>!/^([A-Za-z][A-Za-z0-9_]*\.)+[A-Za-z0-9_]+$/.test(x))||new Set([...s.chosen,...ids]).size>256){$('manualHint').textContent='请检查包名格式，名单最多 256 项';$('manualHint').classList.add('bad');return true}
 ids.forEach(id=>toggleBundle(id,true));s.layer=''
 }
 else return false
 screen(true);return true
}


function moreProfiles(k){
 const index=s.detail||0,p=profiles[index]||profiles[0]||[],file=p[1]==='本地文件'
 if(k==='switch')return dialog('切换配置',profiles.map((x,i)=>btn('useProfile:'+i,radio(s.selected===i)+'<span class="optionText"><strong>'+x[0]+'</strong><span class="mini">'+x[1]+' · '+x[2]+' 个节点</span></span>'+(on()&&s.running===i?'<span class="good mini">使用中</span>':''),'row')).join('')+btn('tab:profiles','管理配置','pill submit'))
 if(k==='exit')return dialog('选择全局节点',nodes.slice(0,profiles[s.selected][2]).map((n,i)=>pickRow('exitNode:'+i,n,protocol(i),'<span class="line '+tone(i)+'">'+latency(i)+tick(i===s.exitNode)+'</span>')).join(''))
 if(k==='more')return dialog(p[0],row('edit',file?'重命名':'编辑名称与链接')+(file?row('reimport','重新导入本地文件'):'')+row('details','配置信息')+(p.hasBackup?row('rollback','恢复上次可用配置'):'<button class="row" disabled><span class="optionText">恢复上次可用配置<span class="mini">暂无可恢复的历史版本</span></span></button>')+btn('delProfile','删除配置','row bad'))
 if(k==='details')return dialog('配置信息',infoRow('名称',p[0])+infoRow('来源',file?'本地 JSON 文件':'订阅链接 (sub.example)')+infoRow('节点数量',p[2]+' 个')+infoRow('最近更新',s.fail===index?'更新失败':p[3])+infoRow('应用范围','全部应用')+infoRow('兼容说明','配置项均正常生效'))
 if(k==='edit')return dialog(file?'重命名':'编辑名称与链接','<label for="draftProfile">配置名称</label><div class="field"><input id="draftProfile" value="'+p[0]+'" maxlength="36"></div><p class="mini help" id="draftHint"></p>'+(!file?'<label>新订阅链接（选填）</label><div class="line"><div class="field grow ellipsis" id="draftLink">'+(p.demoLink?'已设置示例链接':'留空则保持不变')+'</div>'+btn('fillLink',I('paste')+'粘贴','pill')+'</div>':'')+btn('saveEdit','保存','pill primary submit'))
 if(k==='delProfile'){
 const live=on()&&s.running===index
 return confirmSheet('删除配置？','「'+p[0]+'」及其历史备份将从本机移除，无法恢复。'+(live?'删除前会先断开当前 VPN 连接。':''),'removeProfile',live?'断开并删除':'删除')
 }
 if(k==='import'||k==='reimport')return dialog(k==='import'?'从本地文件导入':'重新导入本地文件','<div class="fileDemo">'+pickRow('useFile','sample.json','本地 JSON 文件 · 8 个节点',I('profiles'))+'</div><p class="secondaryNote">此处用示例文件代替系统文件选择器，不会读取设备文件。</p>')
 return ''
}
function manageProfile(a,i){
 if(a==='useProfile'){s.layer='';act('select:'+i);return true}
 if(a==='exitNode'){s.exitNode=i;s.layer=''}
 else if(a==='fillLink'){$('draftLink').textContent='https://sub.example/demo';$('draftLink').dataset.filled='1';return true}
 else if(['switch','exit','delProfile','edit','import','reimport'].includes(a))s.layer=a
 else if(a==='saveEdit'){
 const name=$('draftProfile').value.trim();if(!name){$('draftHint').textContent='请填写配置名称';$('draftHint').classList.add('bad');return true}
 profiles[s.detail][0]=quote(name);if($('draftLink')?.dataset.filled)profiles[s.detail].demoLink=true;s.layer=''
 }
 else if(a==='removeProfile'){
 const removed=s.detail
 clearTimeout(loadTimer);clearTimeout(swapTimer);s.update=-1;s.fail=-1
 if(on()&&s.running===removed)changeConnection(false)
 profiles.splice(removed,1)
 if(!profiles.length){s.selected=0;s.running=0;s.exitNode=0;s.nodeAnchor=null;s.layer='';s.state='off';screen();return true}
 const fix=v=>v>removed?v-1:v===removed?0:v
 s.selected=fix(s.selected);s.running=fix(s.running)
 if(on()&&s.running!==s.selected)s.selected=s.running
 s.picks=s.picks.map(id=>id<profiles[s.selected][2]?id:0)
 if(s.exitNode>=profiles[s.selected][2])s.exitNode=0
 s.fail=-1;s.layer=''
 }
 else if(a==='useFile'||a==='rollback'){
 if(a==='rollback'){profiles[s.detail][3]='昨天 18:40';profiles[s.detail].hasBackup=false}
 else if(s.layer==='import')profiles.push(['sample','本地文件',8,'刚刚'])
 else profiles[s.detail][3]='刚刚'
 s.layer=''
 }
 else return false
 screen(true);return true
}
function showAuxLayer(k){
 if(k==='record')return detailSheet()
 if(k==='disconnectAll')return confirmSheet('断开全部活跃连接？','本次会话的活跃连接将全部断开。','endAll','全部断开')
 return moreProfiles(k)||moreSettings(k)
}
function hideMenus(){
 for(const item of surface.querySelectorAll('.pop:not([hidden])')){item.hidden=true;item.previousElementSibling.setAttribute('aria-expanded','false')}
}
function popover(a){
 const trigger=surface.querySelector('[data-a="'+a+'"]'),menu=trigger.nextElementSibling
 const opening=menu.hidden;hideMenus()
 menu.hidden=!opening;trigger.setAttribute('aria-expanded',String(opening))
}
document.addEventListener('click',e=>{
 const menu=surface.querySelector('.pop:not([hidden])')
 if(menu&&!e.target.closest('.menuAnchor')){hideMenus();if(dev.contains(e.target)){e.stopPropagation();e.preventDefault()}}
},true)
let startDrag=null,blockOpen=false
dev.addEventListener('pointerdown',event=>{
 const card=event.target.closest('.conncard')
 if(!event.target.closest('.disconnect'))dev.querySelectorAll('.connitem.open').forEach(n=>{if(n!==card?.parentNode)n.classList.remove('open')})
 if(!card||!card.nextElementSibling)return
 startDrag={card,x:event.clientX,y:event.clientY,open:card.parentNode.classList.contains('open')}
 card.setPointerCapture(event.pointerId)
})
dev.addEventListener('pointerup',event=>{
 if(!startDrag)return
 const {card,x,y,open}=startDrag;startDrag=null
 const delta=(event.clientX-x)*dev.offsetWidth/dev.getBoundingClientRect().width
 if(open||Math.abs(delta)>22&&Math.abs(event.clientX-x)>Math.abs(event.clientY-y)){
  card.parentNode.classList.toggle('open',delta< -22);blockOpen=true;setTimeout(()=>blockOpen=false,150)
 }
})
dev.addEventListener('pointercancel',()=>startDrag=null)
dev.addEventListener('click',e=>{if(blockOpen&&e.target.closest('.conncard')){e.stopImmediatePropagation();blockOpen=false}},true)

let s=defaults(),toastTimer,swapTimer,loadTimer,stamp=0
const small=()=>s.size==='small',on=()=>s.state==='on'
const widths=()=>sizes[s.size]
const info=(t,v)=>'<div class="between"><span class="subtle">'+t+'</span><span class="ellipsis">'+v+'</span></div>'
const quota=p=>p[4]==null?'':'<div class="quotaBox"><div class="between mini"><span>已用 '+p[4]+' / 100 GB</span><span>'+p[5]+'到期</span></div><div class="quota"><i style="width:'+p[4]+'%"></i></div></div>'
function noProfiles(title){
 return bar(title)+'<div class="body">'+box(I('profiles')+'<h2>尚未添加配置</h2>'+btn('add','添加订阅链接','pill primary')+btn('import','从本地文件导入','pill'),'noProfiles')+'</div>'
}
function home(){
 if(!profiles.length)return noProfiles('首页')
 const p=profiles[s.selected],err=s.state==='error'
 const action=on()?'断开':err?'重试':'连接'
 const title=on()?'已连接':err?'连接已中断':'未连接'
 const des=on()?(s.runStart?'已持续连接 00:00:05':'已持续连接 01:24:36'):err?'原因未确认 '+btn('logs','查看日志','blue'):'点按电源按钮连接'
 const rate=(t,r,n)=>'<div class="rate"><span class="subtle">'+t+'</span><strong>'+(on()?r:'—')+'</strong><span class="mini">本次 '+(on()?(s.runStart?(t==='下行'?'1.45 MiB':'112 KiB'):n):'—')+'</span></div>'
 const hero=box('<div class="state"><div class="summary"><div class="line"><i class="dot '+(err?'fail':on()?'':'off')+'"></i>'+title+'</div><div class="desc">'+des+'</div></div><div class="control">'+btn('power','<span class="switchicon">'+I('power')+'</span><small>'+action+'</small>',on()?'active':err?'retry':'offline',action+' VPN')+'</div></div><div class="rates">'+rate('下行','2.36 MiB/s','436.18 MiB')+rate('上行','86.4 KiB/s','28.63 MiB')+'</div>','hero')
 const shortcut=(a,i,t,c)=>btn(a,'<div class="between"><span class="line"><span class="headicon">'+I(i)+'</span><h3>'+t+'</h3></span>'+arrow+'</div><div class="stack" style="gap:7px">'+c+'</div>','box shortcut')
 const rules=s.mode===0?row('tab:nodes','策略分流','共 '+groups.length+' 组','grouphead'):s.mode===1?row('exit','全局出口','<span title="'+nodes[s.exitNode]+'">'+nodes[s.exitNode]+'</span>'):line('直连模式','不使用代理')
 const prof=box(row('switch',on()&&s.running!==s.selected?'切换中…':'当前配置','<span title="'+p[0]+'">'+p[0]+'</span>',on()&&s.running!==s.selected?'switching':'')+(small()?'':('<div class="subtle">'+p[1]+' · '+p[2]+' 个节点 · '+p[3]+(p[1]==='订阅'?' 更新':' 导入')+'</div>'))+(p[4]!=null?'<div><div class="between mini"><span>已用 '+p[4]+' GB / 100 GB</span><span>'+p[5]+'到期</span></div><div class="quota"><i style="width:'+p[4]+'%"></i></div></div>':''),'pad homeprofile')
 const links='<div class="shortcuts">'+shortcut('connections','chain','连接',info('活跃',on()?countActive():'—')+info('已关闭',on()?countEnded():'—'))+shortcut('apps','apps','分应用',info('模式',modes[s.apps])+info('名单',['配置默认','无',s.chosen.length+' 个应用',s.chosen.length+' 个应用'][s.apps]))+'</div>'
 return bar('首页')+'<div class="body home">'+hero+'<div class="homegrid">'+box('<div class="mode">'+seg('mode',['规则','全局','直连'],s.mode)+'</div><div class="rulebody">'+rules+'</div>','policy')+prof+links+'</div></div>'
}

ICONS.bolt='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"><path d="M14 2 5 14h6l-1 8 9-12h-6z"/></svg>'
const protocol=i=>['VLESS','VLESS','Trojan','Trojan','VLESS','Trojan'][i%6]
const countFor=g=>Math.min(profiles[s.selected][2],[8,8,8,30,4,3][g]??(g%3===0?12:8))
function members(g){
 const base=Array.from({length:countFor(g)},(_,i)=>i)
 if(g===1)return [1,2,3,4,5,6,7,0]
 return base
}
const stateOf=i=>({16:'超时',17:'不支持',18:'失败',19:''}[i]??null)
const badLatency=i=>i===16||i===18
const latency=i=>stateOf(i)??(i===20?398:times[i])+' ms'
const tone=i=>badLatency(i)?'bad':stateOf(i)!==null?'mini':(i===20||times[i]>350)?'bad':times[i]>150?'warn':'good'
function shownGroups(){
 const q=s.keyword.trim().toLowerCase()
 return groups.map((title,g)=>{
 const match=title.toLowerCase().includes(q)
 let ids=members(g).filter(id=>(match||nodes[id].toLowerCase().includes(q)||protocol(id).toLowerCase().includes(q))&&(!s.hideTimeout||!badLatency(id)))
 if(s.sorted)ids.sort((a,b)=>(stateOf(a)!==null?999:parseInt(latency(a)))-(stateOf(b)!==null?999:parseInt(latency(b))))
 return {title,g,ids}
 }).filter(item=>item.ids.length)
}
function isOpen(g){return s.keyword.trim()?s.searchOpen[g]!==false:s.open[g]===true}
function memberButton(g,id){
 const active=s.picks[g]===id,auto=g===4
 const value='<span class="ms '+tone(id)+'">'+latency(id)+'</span>'
 const node='<span class="nodeTitle"><span class="ellipsis">'+nodes[id]+'</span>'+(active?I('check'):'')+'</span>'
 return '<button class="nodeOption'+(auto?' autoNode':'')+'" title="'+nodes[id]+'" data-a="member:'+g+':'+id+'" aria-pressed="'+active+'" '+(auto||s.probe>=0?'disabled':'')+' aria-label="'+groups[g]+'，'+nodes[id]+'，'+latency(id)+'">'+node+'<span class="nodeMeta"><span class="mini">'+protocol(id)+'</span>'+value+'</span></button>'
}
function panel(item){
 const {title,g,ids}=item,expanded=isOpen(g),sel=s.picks[g]
 const chip=g===4?'<span class="mini auto">自动</span>':''
 const selText='<span class="selection ellipsis">'+(g===4?'当前 ':'已选 ')+nodes[sel]+'</span>'
 const total='<span class="mini sizeText">'+(ids.length<countFor(g)?ids.length+' / '+countFor(g):ids.length)+(small()?'':' 个节点')+'</span>'
 const probe='<button aria-label="测试'+title+'的延迟" class="circle '+(s.probe===g?'spin':'')+'" data-a="test:'+g+'" '+(!on()||s.probe>=0?'disabled':'')+'>'+I(s.probe===g?'refresh':'bolt')+'</button>'
 const hdr='<div class="groupBar"><button aria-expanded="'+expanded+'" class="groupName" data-a="fold:'+g+'"><span class="groupInfo"><span class="line"><strong class="ellipsis">'+title+'</strong>'+chip+'</span>'+selText+'</span>'+total+'</button>'+probe+circle('fold:'+g,expanded?'chevronUp':'chevronDown',(expanded?'收起':'展开')+title)+'</div>'
 const memberList=expanded?'<div class="options '+(s.list?'listStyle':'')+'">'+ids.map(i=>memberButton(g,i)).join('')+'</div>':''
 return '<section class="box groupPanel" data-g="'+g+'">'+hdr+memberList+'</section>'
}
function fillGroups(){
 const shown=shownGroups()
 if(!shown.length)return '<div class="empty">没有匹配的分组或节点<br>'+btn('clearSearch','清除搜索','link')+'</div>'
 return shown.map(panel).join('')
}
function allIcon(){
 const shown=shownGroups(),allClosed=shown.every(item=>!isOpen(item.g))
 return circle('toggleAll',allClosed?'expandAll':'collapseAll',allClosed?'全部展开':'全部收起')
}
function nodePage(){
 if(!profiles.length)return noProfiles('节点')
 if(!groups.length)return bar('节点')+'<div class="body"><div class="empty">当前配置没有策略组<br>'+btn('tab:profiles','查看配置','link')+'</div></div>'
 const right=circle('search',s.search?'close':'search',s.search?'关闭搜索':'搜索分组、节点或协议')+circle('sort','sort','布局与排序')+'<span id="allIcon">'+allIcon()+'</span>'
 const find=s.search?'<div class="findSlot">'+searchBox('搜索分组、节点或协议')+'</div>':''
 return bar('节点',right)+find+'<div class="body multi" id="allGroups">'+fillGroups()+'</div>'
}
function rememberNodes(){
 const list=$('allGroups')
 if(!list||s.keyword)return
 const z=dev.getBoundingClientRect().width/dev.offsetWidth
 const top=list.getBoundingClientRect().top
 const first=[...list.querySelectorAll('.groupPanel')].find(it=>it.getBoundingClientRect().bottom>top)
 if(first)s.nodeAnchor=[first.dataset.g,(first.getBoundingClientRect().top-top)/z]
}
function restoreNodes(){
 const list=$('allGroups')
 if(!list||!s.nodeAnchor)return
 const g=list.querySelector('[data-g="'+s.nodeAnchor[0]+'"]')
 if(g)list.scrollTop+=(g.getBoundingClientRect().top-list.getBoundingClientRect().top)/(dev.getBoundingClientRect().width/dev.offsetWidth)-s.nodeAnchor[1]
}
function applySearch(){
 const list=$('allGroups')
 if(!list)return
 if(!s.keyword)rememberNodes()
 s.keyword=$('search').value;s.searchOpen={}
 list.innerHTML=fillGroups();$('allIcon').innerHTML=allIcon();list.scrollTop=0
 if(!s.keyword)restoreNodes()
}
function profilePage(){
 if(!profiles.length)return noProfiles('配置')
 const list=profiles.map((p,i)=>{
 const sel=i===s.selected,running=i===s.running&&on(),local=p[1]==='本地文件'
 const meta=s.update===i||s.update===-2&&!local?'正在更新…':s.fail===i?'<span class="bad">更新失败，点刷新重试</span>':(sel&&on()&&!running?'正在切换…':p[1]+' · '+p[2]+' 个节点 · '+p[3]+(small()?'':local?' 导入':' 更新'))
 const inner='<span class="bullet '+(sel?'current':'')+'"></span><div class="grow"><div class="line"><span class="name ellipsis">'+p[0]+'</span>'+(running?'<span class="mini good">使用中</span>':'')+'</div><div class="details ellipsis">'+meta+'</div></div>'+quota(p)
 return box(btn('select:'+i,inner,'choose')+(local?'<div style="width:44px"></div>':circle('update:'+i,'refresh','更新'+p[0]))+circle('more:'+i,'more',p[0]+'的更多操作'),'profile')
 }).join('')
 return bar('配置',btn('update:-2','全部更新','pill')+branch(btn('addmenu',I('plus')+'添加','pill primary'),'添加配置',btn('add','添加订阅链接')+btn('import','从本地文件导入 (.json)')))+'<div class="body">'+list+'</div>'
}
function settingsPage(){
 const network=section('网络',row('dns','DNS 解析',dns[s.dns])+row('apps','分应用代理',modes[s.apps])+row('probe','延迟测速地址',probeNames[s.probeChoice])+row('connections','连接管理'))
 const other=section('通用',row('theme','深色模式',themeNames[s.theme])+row('notify','状态栏与通知'))+section('支持与关于',row('logs','运行日志')+row('about','关于'))
 return bar('设置')+'<div class="body"><div class="settingsgrid">'+network+'<div class="stack">'+other+'</div></div></div>'
}


const exampleLogs=[
 [1,'sing-box started'],[1,'router: updated default interface'],[1,'inbound/tun: inbound connection to cdn.example:443'],[1,'outbound: connection to static.example:443'],[2,'dns: exchange failed for cache.example · context deadline exceeded'],[1,'dns: exchanged cache.example'],[1,'inbound/tun: inbound packet connection to media.example:443'],[1,'outbound: packet connection to media.example:443'],[3,'connection: dial tcp api.example:443 · i/o timeout'],[1,'dns: exchanged api.example'],[1,'outbound: connection to api.example:443'],[1,'inbound/tun: inbound connection to assets.example:443'],[2,'connection: upload closed · broken pipe'],[1,'dns: exchanged images.example'],[1,'outbound: connection to images.example:443'],[1,'inbound/tun: packet connection to time.example:123'],[1,'outbound: connection to mail.example:443'],[1,'dns: exchanged docs.example'],[1,'inbound/tun: inbound connection to docs.example:443'],[1,'outbound: connection to docs.example:443']
]
const levels=['全部','信息','警告','错误']
function rows(){
 if(s.state==='off'||s.cleared) return '<div class="empty">'+(s.cleared?'已清空当前显示':'连接后可查看运行日志')+'</div>'
 const data=s.runStart?exampleLogs.slice(0,4):exampleLogs
 return data.map(([lvl,txt],i)=>s.filter&&s.filter!==lvl||!txt.includes(s.keyword.trim().toLowerCase())?'':'<div class="logline"><span class="mini">'+clockText(s.runStart?s.runStart+3+i:49*60+13+i*2)+'</span><span class="lvl '+['','blue','warn','bad'][lvl]+'">'+levels[lvl]+'</span><span>'+txt+'</span></div>').join('')||'<div class="empty">没有匹配的日志<br>'+btn('clearFilter','清除筛选','link')+'</div>'
}

function changeConnection(connect){
 clearTimeout(swapTimer)
 const history=s.lifeCleared?[]:attempts().slice()
 const next=()=>clockText(++s.now)
 if(connect){
  s.state='on';s.runStart=s.now+1;s.cleared=false;s.refresh=true;s.follow=true;s.filter=0;s.paused=false
  const events=[[next(),'应用','发起连接'],[next(),'VPN','连接服务已启动'],[next(),'应用','已收到服务响应'],[next(),'VPN','隧道已建立'],[next(),'应用','已确认连接']]
  s.now+=5
  history.unshift({state:'已连接',color:'var(--good)',range:events[0][0].slice(0,5)+' 至今',events})
  s.records=sampleRecords().filter(r=>r.age<=5)
 }else{
  s.state='off'
  const active=history[0]?.state==='已连接'?history.shift():null
  const newlyClosed=[[next(),'应用','用户请求断开'],[next(),'VPN','隧道已关闭'],[next(),'应用','确认断开']]
  const start=active?.events[0]?.[0].slice(0,5)
  const end=clockText(s.now).slice(0,5)
  history.unshift({state:'主动断开',color:'var(--weak)',range:start&&start!==end?start+' – '+end:end,events:[...(active?.events||[]),...newlyClosed]})
 }
 s.timeline=history;s.lifeCleared=false;s.openRuns={0:true};s.diagTop=0;s.running=s.selected
}
function attempts(){
 if(s.timeline)return s.timeline
 const opened=[
 ['07:24:24','应用','发起连接'],
 ['07:24:25','VPN','连接服务已启动'],
 ['07:24:26','应用','已收到服务响应'],
 ['07:24:27','VPN','隧道已建立'],
 ['07:24:28','应用','已确认连接']
 ]
 const recent = s.state==='error'
 ?{state:'连接意外中断',color:'var(--warn)',range:'07:24 – 08:49',events:[...opened,['08:49:51','应用','与连接服务失去联系'],['08:49:53','应用','无法恢复会话，原因未确认']]}
 :s.state==='off'?{state:'主动断开',color:'var(--weak)',range:'07:24 – 08:49',events:[...opened,['08:49:49','应用','用户请求断开'],['08:49:51','VPN','隧道已关闭'],['08:49:52','应用','确认断开']]}
 :{state:'已连接',color:'var(--good)',range:'07:24 至今',events:opened}
 const denied={state:'连接失败',range:'07:23',color:'var(--bad)',events:[['07:23:12','应用','发起连接'],['07:23:12','应用','请求 VPN 授权'],['07:23:16','应用','用户拒绝授权']]}
 const done={state:'主动断开',range:'07:02 – 07:18',color:'var(--weak)',events:[['07:02:30','应用','发起连接'],['07:02:31','VPN','连接服务已启动'],['07:02:32','应用','已确认连接'],['07:18:05','应用','用户请求断开'],['07:18:06','VPN','隧道已关闭'],['07:18:07','应用','确认断开']]}
 const app={state:'应用与服务',range:'其他事件',color:'var(--weak)',events:[['07:01:32','应用','应用启动'],['07:01:33','应用','进入前台'],['07:44:04','应用','进入后台'],['08:49:00','应用','返回前台']]}
 return [recent,denied,done,app]
}
function processGroup(rec,i){
 const expanded=!!s.openRuns[i]
 const head='<button aria-expanded="'+expanded+'" data-a="attempt:'+i+'" class="attemptTitle"><span class="outcome"><i class="dot" style="background:'+rec.color+'"></i>'+rec.state+'</span><span class="timeRange">'+rec.range+'</span>'+I(expanded?'chevronUp':'chevronDown')+'</button>'
 const detail=rec.events.map(([ts,source,msg])=>'<div class="evt"><time>'+ts+'</time><span class="role '+(source==='VPN'?'vpn':'')+'">'+source+'</span><span>'+msg+'</span></div>').join('')
 return '<section class="attempt">'+head+(expanded?'<div class="eventList">'+detail+'</div>':'')+'</section>'
}
function diag(){
 const controls='<div class="between lifeBar"><h2>进程监控日志</h2><div class="line">'+btn('reloadLife','刷新','link')+'<button class="link" data-a="clearLife" '+(s.lifeCleared?'disabled':'')+'>清空</button></div></div>'
 const records=s.lifeCleared?'<div class="empty">暂无进程记录</div>':'<div class="lifeDate">12 月 12 日</div>'+attempts().map(processGroup).join('')
 const techContent=line('内核','sing-box')+line('策略组与节点选择','支持')+line('节点延迟测速','支持')+line('流量统计','支持')+line('活跃连接管理','支持')
 const tech=box('<button class="row techTitle" data-a="tech" aria-expanded="'+!!s.tech+'">技术信息'+I(s.tech?'chevronUp':'chevronDown')+'</button>'+(s.tech?'<div class="techInner">'+techContent+'</div>':''))
 return '<div id="lifePanel" class="diagpanel">'+box(controls+records,'processCard')+tech+btn('copy','复制脱敏诊断报告','pill submit')+'<p class="copyNote">报告不包含进程监控日志</p></div>'
}
function moreLogs(){
 const icon=d=>'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="'+d+'"/></svg>'
 const duplicate=icon('M10 7h9q2 0 2 2v10q0 2-2 2H9q-2 0-2-2V9q0-2 3-2ZM16 4V3H5Q3 3 3 5v11h1')
 const clear=icon('M4 18l-1-1q-1-1 0-2L14 4q1-1 2 0l5 5q1 1 0 2l-9 9H6zM9 9l7 7M11 20h10')
 return '<div class="menuAnchor"><button class="circle" id="logTrigger" data-a="logMenu" aria-haspopup="menu" aria-expanded="false" aria-controls="logActions" aria-label="更多操作">'+I('more')+'</button><div id="logActions" role="menu" aria-label="内核日志操作" hidden><button role="menuitem" data-a="copy">'+duplicate+'复制可见日志</button><button role="menuitem" data-a="clear">'+clear+'清空当前显示</button></div></div>'
}
function toggleActions(open,focus=false){
 const pop=$('logActions'),trigger=$('logTrigger')
 if(!pop||!trigger)return
 pop.hidden=!open;trigger.setAttribute('aria-expanded',String(open))
 if(open){
  pop.querySelector('[data-a="copy"]').disabled=!document.querySelector('.logline')
  pop.querySelector('[data-a="clear"]').disabled=s.cleared||s.state==='off'
  if(focus)(pop.querySelector('button:not(:disabled)')||trigger).focus({preventScroll:true})
 }else if(focus)trigger.focus({preventScroll:true})
}
document.addEventListener('click',evt=>{
 const pop=$('logActions')
 if(!pop||pop.hidden||evt.target.closest('.menuAnchor'))return
 toggleActions(false)
 if(dev.contains(evt.target)){evt.stopPropagation();evt.preventDefault()}
},true)
function logsPage(){
 if(small()&&s.diag)return bar('诊断','',true)+'<div class="body">'+diag()+'</div>'
 const right=btn('diag',I('diag')+'进程日志','pill processLink '+(s.diag?'active':''),s.diag?'收起进程日志':'查看进程日志')+circle('search',s.search?'close':'search','搜索日志')+moreLogs()
 const status=on()?'':s.state==='off'?'未连接':'已结束 · 只读'
 const refreshSwitch=on()?'<button class="mini" role="switch" aria-checked="'+s.refresh+'" aria-label="自动刷新" data-a="refresh">自动刷新'+toggle(s.refresh)+'</button>':''
 const recap='<div class="row kernelBar" role="group" aria-label="内核日志控制"><span class="kernelHeading"><span class="kernelTitle">内核日志</span>'+(status?'<span class="mini">'+status+'</span>':'')+'</span>'+refreshSwitch+'</div>'
 return bar('运行日志',right,true)+'<div class="body logs">'+seg('filter',levels,s.filter)+(s.search?searchBox('搜索域名、规则或错误'):'')+'<div class="logsheet '+(s.diag?'diag':'')+'">'+box(recap+'<div id="loglist" class="loglist">'+rows()+'</div><button data-a="resume" class="pill primary resume" id="resume" hidden>回到最新</button>','stream')+(s.diag?diag():'')+'</div></div>'
}
function dialog(t,c){
 return '<div class="sheet" role="dialog" aria-modal="true" aria-label="'+t+'"><div class="between title"><h2>'+t+'</h2>'+circle('close','close','关闭')+'</div>'+c+'</div>'
}
function layer(){
 const k=s.layer
 if(!k)return ''
 const aux=showAuxLayer(k);if(aux)return aux
 if(k==='add')return dialog('添加订阅','<label>订阅链接</label><div class="line"><div class="field grow ellipsis '+(s.sample?'filled':'')+'">'+(s.sample?'https://sub.example/demo':'https://…')+'</div>'+btn('sample',I('paste')+'粘贴','link','填入演示地址，不读取剪贴板')+'</div><div class="mini help '+(s.invalid?'bad':'')+'" id="helper">'+(s.invalid?'请填写订阅链接':'支持 sing-box JSON 订阅链接')+'</div><div style="margin-top:12px"><label for="newName">名称（选填）</label><div class="field"><input id="newName" maxlength="36" autocomplete="off" placeholder="留空则自动识别"></div></div>'+btn('submit','添加订阅','pill primary submit'))
 if(k==='sort')return dialog('布局与排序',seg('layout',['卡片','单列列表'],s.list?1:0)+'<div style="height:12px"></div>'+['默认顺序','按延迟从低到高','隐藏超时和失败节点'].map((t,i)=>{const selected=i===(s.sorted?1:s.hideTimeout?2:0);return btn('order:'+i,t+(selected?I('check'):''),'row '+(selected?'blue':''))}).join(''))
 if(k==='clearLife')return dialog('清空进程监控日志？','<p class="confirm subtle">将移除本地保存的应用和 VPN 服务记录，不影响内核日志。</p><div class="confirmBtns">'+btn('close','取消','pill')+btn('clearConfirmed','清空','pill bad')+'</div>')

 return ''
}
const notes={connections:'点按查看详情，向左滑动断开。切换「刷新失败」试试重试。',apps:'选择名单模式可进入常见应用目录或手动添加。',catalog:'使用内置目录样例，未读取本机应用。',about:'沿用现有关于页内容，外部网站只展示入口。',home:'切换分组数量，或试试开关的三种状态。点「策略分流」查看所有组。',nodes:'展开「工作」查看长名称和测速状态。「即时通讯」为自动组。',profiles:'试试悬停在配置主体与更新按钮上。点击主体才切换配置。',settings:'试试连接管理、分应用代理、测速地址、通知和关于。',logs:'向上滚动暂停跟随。点「进程日志」查看连接过程和诊断。',life:'新增事件方案 · 点开「连接失败」查看授权过程。清空仅影响演示数据。',add:'直接点「添加订阅」查看空值校验。点「粘贴」只会填入演示地址。'}
const display={connections:connectionsPage,apps:appPage,catalog:catalogPage,about:aboutPage,home,nodes:nodePage,profiles:profilePage,settings:settingsPage,logs:logsPage}
function fit(){
 const [w,h]=widths()
 const area=innerHeight-document.querySelector('header').offsetHeight-document.querySelector('footer').offsetHeight-20
 const z=Math.min(1,Math.max(260,innerWidth-36)/w,Math.max(area,400)/h)
 dev.style.width=w+'px';dev.style.height=h+'px';dev.style.transform='scale('+z+')'
 $('viewport').style.width=w*z+'px';$('viewport').style.height=h*z+'px'
 $('scale').textContent=w+' × '+h+' vp · '+Math.round(z*100)+'%'
}
function notify(msg){
 const n=$('toast');clearTimeout(toastTimer);n.textContent=msg;n.hidden=false
 toastTimer=setTimeout(()=>n.hidden=true,2250)
}
function screen(keep=false,motion=false){
 const sameLayer=keep&&s.layer&&s.layer===veil.dataset.panel
 const drafts=sameLayer?[...veil.querySelectorAll('input,textarea')].map(input=>[input.id,input.value]):[]
 const filled=sameLayer&&$('draftLink')?.dataset.filled
 const hintState=sameLayer?[...veil.querySelectorAll('p.help.bad')].map(n=>[n.id,n.textContent]):[]
 const panelY=sameLayer?veil.querySelector('.sheet')?.scrollTop||0:0
 const oldStream=$('loglist');if(oldStream)oldStream.onscroll=null
 const position=keep?surface.querySelector('.body')?.scrollTop||0:0
 if(keep&&oldStream)s.readingTop=oldStream.scrollTop
 if(keep&&$('lifePanel'))s.diagTop=small()&&surface.querySelector('.body:not(.logs)')?position:$('lifePanel').scrollTop
 const logTop=keep?s.readingTop:0
 const sub=!Object.hasOwn(names,s.page)
 $('compare').hidden=s.page!=='connections';$('design').value=s.oldLayout?'old':'new'
 const sidebar=false
 const route=s.layer==='add'?'add':s.page==='logs'&&s.diag?'life':s.page
 for(const [k,v] of Object.entries({size:s.size,amount:groups.length,state:s.page==='connections'&&s.readState||s.state,route}))$(k).value=v
 for(const o of $('state').querySelectorAll('[data-conn]'))o.disabled=o.hidden=s.page!=='connections'
 $('amount').disabled=!profiles.length||!['home','nodes'].includes(s.page)||!!s.layer
 $('state').disabled=!profiles.length
 $('night').setAttribute('aria-pressed',s.dark);$('bigger').setAttribute('aria-pressed',s.big)
 $('note').textContent=notes[route]
 dev.className=[s.size,s.dark?'dark':'',s.big?'big':'',sidebar?'side':''].join(' ')
 $('status').innerHTML='<span class="time">'+clockText(s.now).slice(0,5)+'</span>'+I('signal')+I('battery')
 tabs.hidden=sub
 tabs.innerHTML=Object.entries(names).map(([k,v])=>'<button data-a="tab:'+k+'" '+(s.page===k?'aria-current="page"':'')+'>'+((s.page===k&&k==='home')?I(k).replace('<path','<path class="tabfill"'):I(k))+v+'</button>').join('')
 surface.className=(sub?'sub '+(s.page==='logs'?'logsPage':s.page)+' '+(s.oldLayout&&s.page==='connections'?'older':'adjusted')+' ':s.page+' ')+(motion?'enter':'')
 resizeViewport.disconnect()
 surface.innerHTML=display[s.page]()
 if(s.page!=='logs'){
  const body=surface.querySelector('.body')
  body.style.setProperty('--gutter',(body.offsetWidth-body.clientWidth)+'px')
  resizeViewport.observe(body)
 }
 veil.innerHTML=layer();veil.hidden=!s.layer;veil.dataset.panel=s.layer
 for(const [id,value] of drafts)if($(id))$(id).value=value
 for(const [id,value] of hintState)if($(id)){$(id).textContent=value;$(id).classList.add('bad')}
 if(filled&&$('draftLink')){$('draftLink').textContent='https://sub.example/demo';$('draftLink').dataset.filled='1'}
 $('toast').hidden=true;surface.inert=!!s.layer;tabs.inert=!!s.layer
 fit()
 fitRecords()
 if(panelY&&veil.querySelector('.sheet'))veil.querySelector('.sheet').scrollTop=panelY
 surface.querySelector('.body').scrollTop=small()&&s.diag&&sub?s.diagTop:position
 if($('lifePanel')&&!small())$('lifePanel').scrollTop=s.diagTop
 if($('search'))$('search').value=s.keyword
 if(s.page==='nodes'&&!keep&&!s.keyword)restoreNodes()
 const stream=$('loglist')
 if(stream){
 stream.scrollTop=s.follow?stream.scrollHeight:logTop||0
 const sync=()=>{if(!stream.isConnected)return;s.follow=stream.scrollHeight-stream.clientHeight-stream.scrollTop<3;$('resume').hidden=s.follow}
 stream.onscroll=sync;sync()
 }
}
function navigate(p){
 if(s.page==='nodes')rememberNodes()
 const life=p==='life';if(life)p='logs'
 if(!Object.hasOwn(names,p)&&Object.hasOwn(names,s.page)&&p!=='add')s.previous=s.page
 if(p!=='connections')s.readState=''
 if(p==='connections'&&s.page!==p){s.channel=0;s.paused=false;s.order=0}
 if(p==='catalog')s.category=0
 s.diagTop=0;s.readingTop=0
 s.page=p==='add'?'profiles':p;s.layer=p==='add'?'add':'';s.search=false;s.keyword='';s.diag=life;s.sample=false;s.invalid=false;s.follow=true
 screen(false,true)
}
function act(action){
 const [a,v]=action.split(':'),i=Number(v)
 if(a==='connMenu'||a==='addmenu'){popover(a);return}
 if(a==='connections'||a==='about'||a==='apps'){navigate(a);return}
 if(a==='copySample'){notify('演示不会写入剪贴板');return}
 if(manageConn(a,i)||useSettings(a,i)||manageProfile(a,i))return
 switch(a){
 case 'back': if(s.layer)s.layer='';else if(s.page==='logs'&&small()&&s.diag)s.diag=false;else if(s.page==='catalog')return navigate('apps');else if(!Object.hasOwn(names,s.page))return navigate(s.previous);else return;break
 case 'tab':return navigate(v)
 case 'logs':return navigate('logs')
 case 'mode':s.mode=i;break
 case 'power':changeConnection(!on());break
 case 'clearSearch':if($('search')){$('search').value='';applySearch()}return
 case 'fold':{
 const target=surface.querySelector('[data-g="'+i+'"]')
 const current=isOpen(i),before=target?.getBoundingClientRect().top
 if(s.keyword.trim())s.searchOpen[i]=!current;else s.open[i]=!current
 const item=shownGroups().find(entry=>entry.g===i)
 if(target&&item)target.outerHTML=panel(item)
 $('allIcon').innerHTML=allIcon()
 const list=$('allGroups'),next=surface.querySelector('[data-g="'+i+'"]')
 if(next&&!current){
 const z=dev.getBoundingClientRect().width/dev.offsetWidth
 const visible=list.getBoundingClientRect()
 const head=(before-visible.top)/z
 if(head>list.clientHeight-230||head<0)list.scrollTop+=head-4
 }
 return
 }
 case 'toggleAll':{
 const shown=shownGroups(),expand=!shown.some(it=>isOpen(it.g))
 for(const it of shown){if(s.keyword.trim())s.searchOpen[it.g]=expand;else s.open[it.g]=expand}
 $('allGroups').innerHTML=fillGroups();$('allIcon').innerHTML=allIcon();$('allGroups').scrollTop=0;return
 }
 case 'member':{
 if(i===4)return
 const id=Number(action.split(':')[2]);s.picks[i]=id
 const target=surface.querySelector('[data-g="'+i+'"]'),item=shownGroups().find(it=>it.g===i)
 if(target&&item)target.outerHTML=panel(item)
 return
 }
 case 'sort':s.layer='sort';break
 case 'layout':s.list=!!i;break
 case 'order':s.sorted=i===1;s.hideTimeout=i===2;s.layer='';break
 case 'search':
 if(s.page==='nodes'){
 rememberNodes();s.search=!s.search;s.keyword='';s.searchOpen={};screen(false);$('search')?.focus();return
 }
 s.search=!s.search;s.keyword='';screen(true);$('search')?.focus();return
 case 'test':{
 if(s.probe>=0||!on())return
 s.probe=i;screen(true)
 const active=s;setTimeout(()=>{if(active===s&&s.probe===i){s.probe=-1;screen(true);if(s.page==='nodes')notify('测速演示完成，未发起网络请求')}},900);return
 }
 case 'select':
 if(i!==s.selected)s.exitNode=0
 if(s.selected!==i){s.open={0:true,1:true};s.nodeAnchor=null;s.searchOpen={}}
 s.selected=i;s.picks=s.picks.map((id,index)=>id<profiles[i][2]?id:0);clearTimeout(swapTimer)
 if(!on())s.running=i
 else if(s.running!==i)swapTimer=setTimeout(()=>{s.running=s.selected;screen(true)},900)
 break
 case 'update':
 clearTimeout(loadTimer);s.update=i
 const fail=i===1&&s.fail!==1
 loadTimer=setTimeout(()=>{s.update=-1;s.fail=fail?i:-1;screen(true);if(!fail)notify('样例已更新')},650)
 break
 case 'close':s.layer='';break
 case 'more':s.detail=i;s.layer='more';break
 case 'add':s.sample=false;s.invalid=false;s.layer='add';break
 case 'sample':s.sample=true;s.invalid=false;break
 case 'submit':if(!s.sample){s.invalid=true;break}
 {const profile=[quote($('newName').value.trim()||'示例订阅'),'订阅',12,'刚刚'];profile.demoLink=true;profiles.push(profile);s.layer='';screen(true)
 if(s.page==='profiles'){const list=surface.querySelector('.body');list.scrollTop=list.scrollHeight}
 return notify('已添加到预览，未发起网络请求')}
 case 'details':case 'dns':case 'theme':s.layer=a;break
 case 'logMenu':toggleActions($('logActions').hidden);return
 case 'set':s[s.layer]=i;s.layer='';break
 case 'diag':s.diag=!s.diag;break
 case 'attempt':s.openRuns[i]=!s.openRuns[i];break
 case 'tech':s.tech=!s.tech;break
 case 'reloadLife':return notify(s.lifeCleared?'暂无新记录':'已刷新样例记录')
 case 'clearLife':s.layer='clearLife';break
 case 'clearConfirmed':s.layer='';s.lifeCleared=true;s.timeline=[];s.diagTop=0;screen(true);return notify('进程记录已清空，内核日志保留')
 case 'refresh':{
 if(!on())return
 s.refresh=!s.refresh
 const control=surface.querySelector('[data-a="refresh"]')
 control.setAttribute('aria-checked',String(s.refresh))
 control.querySelector('.toggle').classList.toggle('on',s.refresh)
 return
 }
 case 'resume':s.follow=true;break
 case 'filter':s.filter=i;s.follow=true;break
 case 'clearFilter':s.keyword='';s.filter=0;s.follow=true;break
 case 'clear':s.layer='';s.cleared=true;break
 case 'copy':if($('logActions')&&!$('logActions').hidden){toggleActions(false,true);return notify('复制演示，不写入剪贴板')}s.layer='';screen(true);return notify('仅演示入口，不写入剪贴板')
 default:return
 }
 screen(true)
}
dev.addEventListener('click',e=>{const hit=e.target.closest('[data-a]');if(hit){if(hit.id==='logTrigger'&&e.detail===0)toggleActions($('logActions').hidden,true);else act(hit.dataset.a)}else if(e.target===veil)act('close')})
dev.addEventListener('input',e=>{
 if(e.target.id!=='search')return
 if(s.page==='nodes')return applySearch()
 s.keyword=e.target.value
 if(s.page==='connections'&&$('connectionRows')){$('connectionRows').innerHTML=connItems();fitRecords();return}
 if(s.page==='catalog'){$('directory').innerHTML=catalogRows();return}
 if($('loglist')){const log=$('loglist');log.innerHTML=rows();log.scrollTop=log.scrollHeight;$('resume').hidden=true;s.follow=true}
})
document.addEventListener('keydown',e=>{
 if(e.key==='Escape'&&surface.querySelector('.pop:not([hidden])')){hideMenus();return}
 const pop=$('logActions')
 if(pop&&!pop.hidden){
  if(e.key==='Escape'||e.key==='Tab'){toggleActions(false,true);if(e.key==='Escape')e.preventDefault();return}
  if(['ArrowUp','ArrowDown','Home','End'].includes(e.key)){
   const items=[...pop.querySelectorAll('button:not(:disabled)')]
   if(!items.length)return
   e.preventDefault()
   const idx=items.indexOf(document.activeElement)
   const next=e.key==='Home'?0:e.key==='End'?items.length-1:e.key==='ArrowDown'?(idx+1)%items.length:idx<=0?items.length-1:idx-1
   items[next].focus({preventScroll:true});return
  }
 }
 if(e.target===$('logTrigger')&&['ArrowDown','ArrowUp'].includes(e.key)){
  e.preventDefault();toggleActions(true,true);return
 }
 if(e.key==='Escape')act('back')
})
const resizeViewport=new ResizeObserver(entries=>{
 for(const entry of entries){
  const target=entry.target
  if(!target.isConnected)continue
  const width=target.offsetWidth-target.clientWidth
  if(target.style.getPropertyValue('--gutter')!==width+'px')target.style.setProperty('--gutter',width+'px')
 }
})
$('design').onchange=e=>{s.oldLayout=e.target.value==='old';screen(true)}
$('route').onchange=e=>navigate(e.target.value)
$('amount').onchange=e=>{
 groups=allGroups.slice(0,Number(e.target.value));s.open={0:true,1:true};s.nodeAnchor=null;s.search=false;s.keyword='';s.searchOpen={};screen()
}
for(const k of ['size','state'])$(k).onchange=e=>{
 if(s.page==='nodes')rememberNodes()
 s[k]=e.target.value
 if(k==='state'){
  s.readState=s.page==='connections'&&['unavailable','failed','stale'].includes(s.state)?s.state:''
  if(s.readState)s.state='on'
  if(s.layer==='record'||s.layer==='disconnectAll')s.layer=''
  if(!s.readState||s.readState==='unavailable'){s.search=false;s.keyword=''}
  s.running=s.selected;s.probe=-1
  if(!s.readState&&s.page!=='connections'){s.runStart=0;s.now=currentSec;s.timeline=s.lifeCleared?[]:null;s.cleared=false;s.openRuns={0:true}}
 }
 screen(true)
 if(s.page==='nodes'&&!s.keyword)restoreNodes()
}
$('night').onclick=()=>{s.dark=!s.dark;s.theme=s.dark?2:1;screen(true)}
$('bigger').onclick=()=>{s.big=!s.big;screen(true)}
$('reset').onclick=()=>{clearTimeout(swapTimer);clearTimeout(loadTimer);groups=allGroups.slice(0,20);profiles.splice(0,profiles.length,...seedProfiles.map(p=>p.slice()));profiles[0].hasBackup=true;s=defaults();screen()}
window.addEventListener('resize',fit)
if(innerWidth<630)s.size='small'
const startPage=location.hash.slice(1)
s.previous='settings'
if(startPage&&Array.from($('route').options).some(o=>o.value===startPage))navigate(startPage)
else{s.page='logs';screen()}
