import { afterEach, describe, expect, it, vi } from 'vitest'
import { GitHubDemoProjectFlowSyncHub } from './githubDemoSyncHub'

const files=new Map<string,string>()
const directories=new Set<string>()
function response(status:number,value:unknown):Response{return new Response(JSON.stringify(value),{status,headers:{'Content-Type':'application/json'}})}
function pathFromUrl(input:RequestInfo|URL):string {
  const url=new URL(String(input))
  const marker='/contents/'
  return url.pathname.includes(marker)?decodeURIComponent(url.pathname.split(marker)[1]??'').replace(/\/$/,''):''
}

describe('GitHubDemoProjectFlowSyncHub',()=>{
  afterEach(()=>{vi.unstubAllGlobals();files.clear();directories.clear()})
  it('publishes immutable encrypted packages and signed acknowledgements',async()=>{
    vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
      const path=pathFromUrl(input);const method=init?.method??'GET'
      if(method==='GET'){
        if(!path)return response(200,{full_name:'AI-Hobbiest/ProjectFlow'})
        if(files.has(path))return response(200,{type:'file',encoding:'base64',content:btoa(files.get(path)!)})
        const children=[...directories].filter(value=>value.startsWith(path+'/')&&value.slice(path.length+1).indexOf('/')<0).map(value=>({name:value.slice(path.length+1),type:'dir'}))
        const directFiles=[...files.keys()].filter(value=>value.startsWith(path+'/')&&value.slice(path.length+1).indexOf('/')<0).map(value=>({name:value.slice(path.length+1),type:'file'}))
        return children.length||directFiles.length?response(200,[...children,...directFiles]):response(404,{message:'Not Found'})
      }
      if(method==='PUT'){
        const body=JSON.parse(String(init?.body)) as {content:string}
        const content=atob(body.content);files.set(path,content)
        const segments=path.split('/')
        for(let i=1;i<segments.length;i++)directories.add(segments.slice(0,i).join('/'))
        return response(201,{content:{path}})
      }
      return response(405,{})
    }))
    const hub=await GitHubDemoProjectFlowSyncHub.connect({owner:'AI-Hobbiest',repository:'ProjectFlow',branch:'projectflow-demo-data',hubId:'demo',token:'github_pat_demo_token'})
    const ref=await hub.publishPackage({sourceDeviceId:'device-a',packageId:'package-a',packageSequence:2,encryptedPackage:'encrypted-payload'})
    await expect(hub.readPackage(ref)).resolves.toBe('encrypted-payload')
    await expect(hub.listPackages('device-b')).resolves.toEqual([ref])
    await hub.publishAcknowledgement({acknowledgingDeviceId:'device-b',packageId:'package-a',signedAcknowledgement:'signed-ack'})
    const acknowledgements=await hub.listAcknowledgements()
    expect(acknowledgements).toHaveLength(1)
    await expect(hub.readAcknowledgement(acknowledgements[0])).resolves.toBe('signed-ack')
    await expect(hub.publishPackage({sourceDeviceId:'device-a',packageId:'package-a',packageSequence:2,encryptedPackage:'tampered'})).rejects.toThrow('different contents')
  })
  it('rejects unsafe identifiers and missing credentials',async()=>{
    await expect(GitHubDemoProjectFlowSyncHub.connect({owner:'AI-Hobbiest',repository:'ProjectFlow',branch:'projectflow-demo-data',hubId:'../demo',token:'github_pat_demo_token'})).rejects.toThrow('unsupported characters')
    await expect(GitHubDemoProjectFlowSyncHub.connect({owner:'AI-Hobbiest',repository:'ProjectFlow',branch:'projectflow-demo-data',hubId:'demo',token:''})).rejects.toThrow('fine-grained GitHub token')
  })
})
