/**
 * Per-browser credential vault for the GitHub demo connection.
 * A non-extractable WebCrypto key is stored by IndexedDB; secrets are AES-GCM
 * encrypted before persistence. This avoids plaintext credentials in SQLite,
 * localStorage, URLs, or the GitHub repository.
 */
export interface GitHubDemoBrowserConfig {
  hubId: string
  deviceName: string
  githubToken: string
  syncSecret: string
  deviceKeySecret: string
}
const DB_NAME='projectflow-demo-connection-vault'
const STORE='connection'
const RECORD='current'
type VaultRecord={id:string;key:CryptoKey;iv:number[];ciphertext:number[]}
function openVault():Promise<IDBDatabase>{
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open(DB_NAME,1)
    request.onupgradeneeded=()=>{if(!request.result.objectStoreNames.contains(STORE))request.result.createObjectStore(STORE,{keyPath:'id'})}
    request.onsuccess=()=>resolve(request.result)
    request.onerror=()=>reject(request.error??new Error('Unable to open the browser credential vault.'))
  })
}
async function readRecord():Promise<VaultRecord|undefined>{
  const db=await openVault()
  try{return await new Promise((resolve,reject)=>{const tx=db.transaction(STORE,'readonly');const req=tx.objectStore(STORE).get(RECORD);req.onsuccess=()=>resolve(req.result as VaultRecord|undefined);req.onerror=()=>reject(req.error)})}
  finally{db.close()}
}
async function writeRecord(value:VaultRecord|null):Promise<void>{
  const db=await openVault()
  try{await new Promise<void>((resolve,reject)=>{const tx=db.transaction(STORE,'readwrite');if(value)tx.objectStore(STORE).put(value);else tx.objectStore(STORE).delete(RECORD);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error)})}
  finally{db.close()}
}
export async function saveGitHubDemoBrowserConfig(config:GitHubDemoBrowserConfig):Promise<void>{
  if(!globalThis.crypto?.subtle)throw new Error('Secure browser encryption is unavailable.')
  const key=await crypto.subtle.generateKey({name:'AES-GCM',length:256},false,['encrypt','decrypt'])
  const iv=crypto.getRandomValues(new Uint8Array(12))
  const plaintext=new TextEncoder().encode(JSON.stringify(config))
  const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:new TextEncoder().encode('projectflow-github-demo-config-v1')},key,plaintext)
  await writeRecord({id:RECORD,key,iv:Array.from(iv),ciphertext:Array.from(new Uint8Array(ciphertext))})
}
export async function loadGitHubDemoBrowserConfig():Promise<GitHubDemoBrowserConfig|null>{
  const record=await readRecord()
  if(!record)return null
  try{
    const plaintext=await crypto.subtle.decrypt({name:'AES-GCM',iv:new Uint8Array(record.iv),additionalData:new TextEncoder().encode('projectflow-github-demo-config-v1')},record.key,new Uint8Array(record.ciphertext))
    const value=JSON.parse(new TextDecoder().decode(plaintext)) as GitHubDemoBrowserConfig
    if(!value.hubId||!value.githubToken||!value.syncSecret||!value.deviceKeySecret)throw new Error('Incomplete saved configuration.')
    return value
  }catch{throw new Error('The saved GitHub demo connection could not be unlocked. Clear this browser connection and enrol it again.')}
}
export async function clearGitHubDemoBrowserConfig():Promise<void>{await writeRecord(null)}
