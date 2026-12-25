import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const sourceRoot = join(process.cwd(), 'src')
function walk(directory: string): string[] {
  return readdirSync(directory,{withFileTypes:true}).flatMap(entry=>{
    const path=join(directory,entry.name)
    return entry.isDirectory()?walk(path):/\.(ts|tsx)$/.test(entry.name)?[path]:[]
  })
}
const files=walk(sourceRoot)
const relativePath=(path:string)=>relative(process.cwd(),path).replaceAll('\\','/')
const read=(path:string)=>readFileSync(path,'utf8')

describe('ProjectFlow SQLite runtime boundary',()=>{
  it('keeps direct Dexie access inside the one-time migration adapter only',()=>{
    const allowed=new Set([
      'src/app/DatabaseGate.tsx',
      'src/data/dexieProjectFlowStore.ts',
      'src/data/dexieProjectRepository.ts',
      'src/data/importLegacyProjectFlowAccounts.ts',
    ])
    const violations=files.flatMap(path=>{
      const rel=relativePath(path)
      if(allowed.has(rel)||rel.endsWith('.test.ts')||rel.endsWith('.test.tsx'))return []
      const source=read(path)
      return /from ['"][^'"]*dexieProjectFlowStore|from ['"][^'"]*dexieProjectRepository|new Dexie\(/.test(source)?[rel]:[]
    })
    expect(violations).toEqual([])
  })

  it('does not fetch a public JSON account directory during authentication',()=>{
    const auth=read(join(sourceRoot,'auth','auth.ts'))
    expect(auth).not.toMatch(/projectflow-accounts\.json|loadAccountDirectory|fetch\(/)
  })

  it('exposes a single SQLite runtime provider to application modules',()=>{
    const runtime=read(join(sourceRoot,'data','projectFlowRuntime.ts'))
    expect(runtime).toContain('setActiveProjectFlowStore')
    expect(runtime).toContain('getActiveProjectFlowStore')
    const app=read(join(sourceRoot,'app','App.tsx'))
    expect(app).toContain('projectFlowStore')
  })
})
