import { parseExpressionAt, tokenizer, tokTypes, type Expression } from 'acorn'

export const PINNED_MODEL = 'claude-opus-5.5'
export const DEFAULT_MODEL_RETRIES = 3
export const MAX_MODEL_RETRIES = 10
// Version 1 patches use these exact bytes. Only the migration reader uses them.
export const ORIGINAL_ROUTER = 'function kmi(e,t,n,r){return S0n(e??{},t.root??n,new Set([...t.tried,n]),r)}'
export const ORIGINAL_CAP = 'Tmc=Pe(e=>e.tried.length>=1,"walkIsCapped")'
export const ORIGINAL_RESOLVER_PREFIX = 'function S0n(e,t,n,r){let o=ef().models,s=r==="refusal"?'
export const LEGACY_RESOLVER_PREFIX = 'function S0n(e,t,n,r){if(t==="claude-opus-5.5")return{kind:"declined",reason:"noChainConfigured"};let o=ef().models,s=r==="refusal"?'

export function validateRetryCount(value: number): number {
  if (!Number.isInteger(value) || value < 1 || value > MAX_MODEL_RETRIES) {
    throw new Error(`Retry count must be an integer from 1 to ${MAX_MODEL_RETRIES}.`)
  }
  return value
}

export function retryRouter(count: number): string {
  validateRetryCount(count)
  return 'function kmi(e,t,n,r){' +
    `/*kiro-manager-lite:opus55-retry-v1:${count}*/` +
    `if((t.root??n)==="${PINNED_MODEL}")return r==="refusal"&&t.tried.length<${count}?` +
    `{kind:"target",targetModelId:"${PINNED_MODEL}"}:{kind:"declined",reason:"chainExhausted"};` +
    'return S0n(e??{},t.root??n,new Set([...t.tried,n]),r)}'
}

export function retryCap(count: number): string {
  validateRetryCount(count)
  return `/*kiro-manager-lite:opus55-cap-v1:${count}*/` +
    `Tmc=Pe(e=>e.tried.length>=(e.root==="${PINNED_MODEL}"?${count}:1),"walkIsCapped")`
}

export interface RetrySourceStatus {
  compatible: boolean
  enabled: boolean
  mode: 'off' | 'retry' | 'legacy' | 'unsupported'
  maxRetries: number
  reason?: string
}


const unsupported = 'Kiro’s fallback routing could not be verified. No changes were made.'
const marker = 'kiro-manager-lite:opus55-'
const options = { ecmaVersion: 'latest' } as const
const identifier = '[$A-Za-z_][$\\w]*'
const pattern = (source: string) => parseExpressionAt(source, 0, options)

// Dollar-prefixed names are placeholders for local identifiers. All operators,
// member names, literals, argument positions and control flow must match.
const shapes = {
  router: pattern('function $router($chains,$cursor,$model,$trigger){return $resolver($chains??{},$cursor.root??$model,new Set([...$cursor.tried,$model]),$trigger)}'),
  advance: pattern('function $advance($c,$from,$to,$reason,$kind){$c.root??=$from,$c.tried.push($to),$kind==="model"&&$c.taken++,$c.lastMove={trigger:$reason,from:$from}}'),
  resolver: pattern('function $resolver($chains,$root,$tried,$trigger){' +
    'let $models=$catalog().models,$defaults=$trigger==="refusal"?$models.find($a=>$a.id===$root)?.refusalFallbackModels:void 0,$chain=$chains[$root]??$defaults;' +
    'if(!$chain||$chain.length===0)return{kind:"declined",reason:"noChainConfigured"};' +
    'let $ids=new Set($models.filter($served).map($b=>$b.id)),$choices=$chain.filter($c=>$c!==$root&&$ids.has($c));' +
    'if($choices.length===0)return{kind:"declined",reason:"noServedTarget"};' +
    'let $choice=$choices.find($d=>!$tried.has($d));return $choice===void 0?{kind:"declined",reason:"chainExhausted"}:{kind:"target",targetModelId:$choice}}'),
  resolve: pattern('async($walk,$current,$cause)=>{' +
    'if($cap($walk))return{kind:"declined",reason:"chainExhausted"};' +
    'let $root=$walk.root??$current,$loaded=await $policy.loadChains(),$chains=$loaded.chains??{};' +
    'if($cause==="refusal"&&$auto($root)&&$chains[$root]===void 0)return $policy.autoRefusalEnabled()?{kind:"serverRetry"}:{kind:"declined",reason:"autoRefusalDisabled"};' +
    'let $answer=$router($chains,$walk,$current,$cause);return $answer.kind==="target"?$answer:$declined}'),
  cap: pattern('$cap=$wrap($state=>$state.tried.length>=1,"walkIsCapped")'),
  fresh: pattern('$fresh=$wrap(()=>({tried:[],taken:0}),"newFallbackCursor")')
}

type Bindings = Record<string, string>
function matches(expected: unknown, actual: unknown, names: Bindings): boolean {
  if (expected === actual) return true
  if (!expected || !actual || typeof expected !== 'object' || typeof actual !== 'object') return false
  const a = expected as Record<string, unknown>
  const b = actual as Record<string, unknown>
  if (a.type === 'Identifier' && typeof a.name === 'string' && a.name.startsWith('$')) {
    // Kiro 1.7.25 adds metadata in the caller's declined arm. It is never edited.
    if (a.name === '$declined') return true
    if (b.type !== 'Identifier' || typeof b.name !== 'string') return false
    names[a.name] ??= b.name
    return names[a.name] === b.name
  }
  if (Array.isArray(a) && (!Array.isArray(b) || a.length !== b.length)) return false
  return Object.keys(a).every(key =>
    key === 'start' || key === 'end' || key === 'raw' || matches(a[key], b[key], names))
}

function check(value: unknown): asserts value {
  if (!value) throw new Error(unsupported)
}

function unique(source: string, needle: string): number {
  const start = source.indexOf(needle)
  check(start >= 0 && source.indexOf(needle, start + 1) < 0)
  return start
}

interface Layout {
  routerStart: number
  capStart: number
  names: Bindings
}

// Parse small, anchored expressions rather than allocating an AST for the entire
// extension. A final lexical pass excludes strings, regexes and comments.
function locate(source: string): Layout {
  const positions: number[] = []
  function registration(label: string, inline = false) {
    const double = '"' + label + '"'
    const single = "'" + label + "'"
    const useDouble = source.includes(double)
    const pos = unique(source, useDouble ? double : single)
    if (useDouble) check(!source.includes(single))
    const before = source.slice(Math.max(0, pos - 512), pos)
    const prefix = inline
      ? '(' + identifier + ')\\s*=\\s*(' + identifier + ')\\s*\\([^;=]*=>[^;=]*(?:>=\\s*1\\s*)?,\\s*$'
      : '(' + identifier + ')\\s*\\(\\s*(' + identifier + ')\\s*,\\s*$'
    const found = new RegExp(prefix).exec(before)
    check(found)
    const start = pos - found[0].length
    const end = pos + label.length + 2
    const close = /^\s*\)/.exec(source.slice(end, end + 128))
    check(close)
    positions.push(start, pos)
    return { start, first: found[1], second: found[2], text: source.slice(start, end + close[0].length) }
  }

  const resolver = registration('resolveFallbackTarget')
  const router = registration('nextWalkTarget')
  const advance = registration('advanceFallbackCursor')
  const cap = registration('walkIsCapped', true)
  const fresh = registration('newFallbackCursor', true)
  check(advance.first === router.first && cap.second === router.first && fresh.second === router.first)
  const names: Bindings = { $resolver: resolver.second, $router: router.second, $wrap: router.first }
  check(matches(shapes.fresh, pattern(fresh.text), names))
  check(matches(shapes.cap, pattern(cap.text), names))
  const one = /1\s*,\s*["']walkIsCapped/.exec(cap.text)
  check(one && /[>=\s]/.test(cap.text[one.index - 1]))
  const capStart = cap.start + one.index
  positions.push(capStart)

  function declaration(name: string, arity: number, shape: Expression, bindings: Bindings) {
    // Bundled dependencies can reuse the same short name with different arity.
    const escaped = name.replaceAll('$', '\\$')
    const re = new RegExp('function\\s+' + escaped + '\\s*\\(\\s*' + identifier +
      '(?:\\s*,\\s*' + identifier + '){' + (arity - 1) + '}\\s*\\)\\s*\\{', 'g')
    const hit = re.exec(source)
    check(hit && !re.exec(source))
    const fn = pattern(source.slice(hit.index, hit.index + 4096))
    check(fn.type === 'FunctionExpression' && matches(shape, fn, bindings))
    check(new Set(fn.params.map(p => p.type === 'Identifier' ? p.name : '')).size === arity)
    positions.push(hit.index)
    return hit.index + fn.body.start + 1
  }
  declaration(resolver.second, 4, shapes.resolver, { $resolver: resolver.second })
  declaration(advance.second, 5, shapes.advance, { $advance: advance.second })
  const routerStart = declaration(router.second, 4, shapes.router, names)

  check([names.$cursor, names.$model, names.$trigger, names.$state].every(name => name.length <= 64))
  check(new Set([names.$cap, names.$router, names.$resolver, advance.second, names.$fresh]).size === 5)

  // The same helper can have other callers. Require the primary fallback path
  // to pass the original cursor, model and trigger after the existing gates.
  const caller = /(?:^|[,{])\s*resolveTarget\s*:\s*([$\w]+)\s*\(\s*(async\s*\([\s\S]{1,1600}?)\s*,\s*["']resolveTarget["']\s*\)/g
  const calls = [...source.matchAll(caller)].filter(hit => hit[1] === router.first)
  check(calls.length === 1)
  const match = calls[0]
  positions.push(match.index + match[0].indexOf(match[2]))
  check(matches(shapes.resolve, pattern(match[2]), { $router: names.$router, $cap: names.$cap }))

  const lexer = tokenizer(source, options)
  let token = lexer.getToken()
  let previous = token
  for (const start of positions.sort((a, b) => a - b)) {
    while (token.start < start && token.type !== tokTypes.eof) {
      previous = token
      token = lexer.getToken()
    }
    if (token.type === tokTypes._function) check(source.slice(previous.start, previous.end) !== 'async')
    check(token.start === start && token.type !== tokTypes.template && token.type !== tokTypes.eof)
  }
  return { routerStart, capStart, names }
}

interface Span { start: number; end: number; text: string }
function edit(source: string, ...changes: Span[]): string {
  for (const { start, end, text } of changes.sort((a, b) => b.start - a.start)) {
    source = source.slice(0, start) + text + source.slice(end)
  }
  return source
}

function install(source: string, layout: Layout, count: number): string {
  const { routerStart, capStart, names } = layout
  const { $cursor: cursor, $model: model, $trigger: trigger, $state: state } = names
  const id = JSON.stringify(PINNED_MODEL)
  const route = '/*' + marker + 'retry-v2:' + count + '*/' +
    'if((' + cursor + '.root??' + model + ')===' + id + ')return ' +
    model + '===' + id + '&&' + trigger + '==="refusal"&&' + cursor + '.tried.length<' + count +
    '?{kind:"target",targetModelId:' + id + '}:{kind:"declined",reason:"chainExhausted"};'
  const cap = '/*' + marker + 'cap-v2:' + count + '*/(' + state + '.root===' + id + '?' + count + ':1)'
  return edit(source,
    { start: routerStart, end: routerStart, text: route },
    { start: capStart, end: capStart + 1, text: cap })
}

function analyze(input: string) {
  let source = input
  let mode: RetrySourceStatus['mode'] = 'off'
  let count = DEFAULT_MODEL_RETRIES
  if (input.includes(marker)) {
    const route = /\/\*kiro-manager-lite:opus55-retry-v([12]):(\d{1,2})\*\/[^;]{1,800};/.exec(input)
    check(route)
    count = validateRetryCount(Number(route[2]))
    mode = 'retry'
    if (route[1] === '1') {
      unique(source, retryRouter(count))
      unique(source, retryCap(count))
      source = source.replace(retryRouter(count), ORIGINAL_ROUTER).replace(retryCap(count), ORIGINAL_CAP)
    } else {
      const cap = /\/\*kiro-manager-lite:opus55-cap-v2:\d{1,2}\*\/\([^)]{1,256}\)/.exec(source)
      check(cap)
      source = edit(source,
        { start: route.index, end: route.index + route[0].length, text: '' },
        { start: cap.index, end: cap.index + cap[0].length, text: '1' })
    }
    check(!source.includes(marker) && !source.includes(LEGACY_RESOLVER_PREFIX))
    const layout = locate(source)
    // Never remove or rewrite a marker unless regenerating it at the validated
    // locations reproduces every original byte, including both retry limits.
    if (route[1] === '2') check(install(source, layout, count) === input)
    else check(layout.names.$router === 'kmi' && layout.names.$cap === 'Tmc')
    return { source, layout, mode, count }
  }
  if (source.includes(LEGACY_RESOLVER_PREFIX)) {
    unique(source, LEGACY_RESOLVER_PREFIX)
    source = source.replace(LEGACY_RESOLVER_PREFIX, ORIGINAL_RESOLVER_PREFIX)
    mode = 'legacy'
  }
  const layout = locate(source)
  if (mode === 'legacy') check(layout.names.$resolver === 'S0n')
  return { source, layout, mode, count }
}

export function inspectRetrySource(source: string): RetrySourceStatus {
  try {
    const { mode, count } = analyze(source)
    return { compatible: true, enabled: mode !== 'off', mode, maxRetries: count }
  } catch {
    return { compatible: false, enabled: false, mode: 'unsupported', maxRetries: DEFAULT_MODEL_RETRIES, reason: unsupported }
  }
}

export function transformRetrySource(source: string, enabled: boolean, count: number): string {
  validateRetryCount(count)
  check(typeof enabled === 'boolean')
  const base = analyze(source)
  return enabled ? install(base.source, base.layout, count) : base.source
}
