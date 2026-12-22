import {spawn} from 'node:child_process'
import {once} from 'node:events'
import {resolve,join} from 'node:path'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'


const output=resolve('../handoff/evidence')
const exe=process.env.OPENAGENT_SMOKE_EXECUTABLE
const dir=resolve(exe,'../../profile-'+Date.now())
const userData=join(dir,'userData')
const home=join(dir,'home')
const env={...process.env,HOME:home,USERPROFILE:home,APPDATA:join(home,'AppData','Roaming'),LOCALAPPDATA:join(home,'AppData','Local'),HERMES_HOME:join(home,'.hermes'),TEMP:join(home,'temp'),TMP:join(home,'temp'),CS_TASK_WORKBENCH_REPLAY:'1',CS_TASK_WORKBENCH:'1'}
for(const p of [home,join(home,"Desktop"),join(home,"Documents"),env.APPDATA,env.LOCALAPPDATA,env.TEMP,userData])mkdirSync(p,{recursive:true})
const child=spawn(exe,['--user-data-dir='+userData,'--remote-debugging-port=0','--lang=zh-CN'],{env,stdio:['ignore','pipe','pipe'],windowsHide:false})
let endpoint
child.stderr.on('data',chunk=>{
 const match=String(chunk).match(/DevTools listening on (ws:\/\/[^\s]+)/)
 if(match)endpoint=match[1]
 if(/Error|exception/i.test(String(chunk)))console.error(String(chunk).slice(0,420))
})
child.stdout.on('data',chunk=>{if(/error|exception/i.test(String(chunk)))console.error(String(chunk).slice(0,320))})
let browser
try{
 let port
 for(let i=0;i<150&&!port&&!endpoint;i++){
 await delay(200)
 try{port=Number(readFileSync(join(userData,'DevToolsActivePort'),'utf8').split('\n')[0])}catch{}
 }
 assert(endpoint||port,'No isolated Chromium profile')
 const until=async(fn,label)=>{
 for(let i=0;i<90;i++){const value=await fn();if(value)return value;await delay(180)}
 throw Error('Not visible: '+label)
 }
 const base='http://127.0.0.1:'+(port||new URL(endpoint).port)
 const target=await until(async()=> (await (await fetch(base+'/json/list')).json()).find(t=>t.url.includes('windows/main/index.html')),'main window')
 browser=new WebSocket(target.webSocketDebuggerUrl)
 await once(browser,'open')
 let seq=0
 function send(method,params={}){
 const id=++seq
 return new Promise((ok,fail)=>{
 const timer=setTimeout(()=>fail(Error('Timeout '+method)),7000)
 function reply(ev){
 const msg=JSON.parse(ev.data)
 if(msg.id!==id)return
 clearTimeout(timer)
 browser.removeEventListener('message',reply)
 if(msg.error)fail(Error(msg.error.message));else ok(msg.result)
 }
 browser.addEventListener('message',reply)
 browser.send(JSON.stringify({id,method,params}))
 })
 }
 async function read(expression){
 const result=await send('Runtime.evaluate',{expression,returnByValue:true})
 if(result.exceptionDetails)throw Error(result.exceptionDetails.text)
 return result.result.value
 }
 const has=id=>read('!!document.querySelector("[data-testid='+id+']")')
 const click=id=>read('document.querySelector("[data-testid='+id+']").click()')
 const capture=async(name)=>{
 await delay(600)
 const {data}=await send('Page.captureScreenshot',{format:'png'})
 writeFileSync(join(output,name+'.png'),Buffer.from(data,'base64'))
 }
 await until(()=>has('openagent-welcome'),'welcome')
 console.log(await read('document.body.innerText.slice(0,220)'))
 assert(!/Cherry Studio|CherryIN/.test(await read('document.body.innerText')))
 await send('Emulation.setDeviceMetricsOverride',{width:1280,height:800,deviceScaleFactor:1,mobile:false})
 await capture('OpenAgent-welcome')
 await click('welcome-model')
 await until(async()=>!await has('openagent-welcome'),'model configuration')
 console.log(await read('document.body.innerText.slice(0,110)'))
 await until(()=>read("Array.from(document.querySelectorAll('button')).find(b=>/^(返回|Back)$/.test(b.innerText.trim()))?.textContent"),'provider back')
 await read("Array.from(document.querySelectorAll('button')).find(b=>/^(返回|Back)$/.test(b.innerText.trim())).click()")
 await until(()=>has('welcome-workbench'),'workbench action')
 await click('welcome-workbench')
 await until(()=>has('tw-page'),'workbench page')
 console.log('Workbench opened')
 await capture('OpenAgent-workbench')
} finally {
 browser?.close()
 if(child.exitCode===null)child.kill()
}
