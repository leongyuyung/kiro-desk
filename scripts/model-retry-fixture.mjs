// Independent synthetic excerpts for the two supported routing layouts.
// No installed extension code runs in the VM tests.
const resolver = 'function S0n(e,t,n,r){let o=ef().models,s=r==="refusal"?o.find(p=>p.id===t)?.refusalFallbackModels:void 0,c=e[t]??s;if(!c||c.length===0)return{kind:"declined",reason:"noChainConfigured"};let l=new Set(o.filter(T5e).map(p=>p.id)),u=c.filter(p=>p!==t&&l.has(p));if(u.length===0)return{kind:"declined",reason:"noServedTarget"};let d=u.find(p=>!n.has(p));return d===void 0?{kind:"declined",reason:"chainExhausted"}:{kind:"target",targetModelId:d}}'
const advance = 'function dgi(e,t,n,r,o){e.root??=t,e.tried.push(n),o==="model"&&e.taken++,e.lastMove={trigger:r,from:t}}'
const router = 'function kmi(e,t,n,r){return S0n(e??{},t.root??n,new Set([...t.tried,n]),r)}'
const registration = 'var zTn=Pe(()=>({tried:[],taken:0}),"newFallbackCursor");Pe(dgi,"advanceFallbackCursor");var Tmc;Tmc=Pe(e=>e.tried.length>=1,"walkIsCapped");Pe(kmi,"nextWalkTarget");'
const caller = 'function policy(t){return{resolveTarget:Pe(async(r,o,s)=>{if(Tmc(r))return{kind:"declined",reason:"chainExhausted"};let c=r.root??o,l=await t.loadChains(),u=l.chains??{};if(s==="refusal"&&Y1(c)&&u[c]===void 0)return t.autoRefusalEnabled()?{kind:"serverRetry"}:{kind:"declined",reason:"autoRefusalDisabled"};let d=kmi(u,r,o,s);return d.kind==="target"?d:{kind:"declined",reason:d.reason}},"resolveTarget")}}'
export const fixture = [resolver, 'cs(S0n,"resolveFallbackTarget");', advance, router, registration, caller].join('\n')
export const legacy = fixture.replace('let o=ef()', 'if(t==="claude-opus-5.5")return{kind:"declined",reason:"noChainConfigured"};let o=ef()')
const names = { S0n: 'P0n', ef: 'of', T5e: '_5e', cs: 'ms', dgi: 'Zgi', kmi: 'mgi', zTn: 'axn', Pe: 'Re', Tmc: 'bgc' }
export const renamedFixture = fixture.replace(/\b\w+\b/g, name => names[name] ?? name)
