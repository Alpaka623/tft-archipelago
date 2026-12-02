import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

const DEFAULT_SOURCE_URL = 'https://raw.communitydragon.org/latest/cdragon/tft/en_us.json'
const DEFAULT_OUTPUT_PATH = 'src/data/traits.json'

// Since Set 19 the TFT data ships only with the standalone UE5 client, and CommunityDragon's
// en_us.json stops at Set 18. `--source metatft` reads MetaTFT's per-set lookup instead and
// cross-checks its shop champions against Riot's Data Dragon.
const METATFT_SOURCE = 'metatft'
const metaTftUrl = setNumber => `https://data.metatft.com/lookups/TFTSet${setNumber}_latest_en_us.json`
const DDRAGON_VERSIONS_URL = 'https://ddragon.leagueoflegends.com/api/versions.json'
const ddragonChampionUrl = version => `https://ddragon.leagueoflegends.com/cdn/${version}/data/en_US/tft-champion.json`

function parseArgs(argv) {
  const options = {
    sourceUrl: DEFAULT_SOURCE_URL,
    outputPath: DEFAULT_OUTPUT_PATH,
    setNumber: null,
  }

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const next = argv[i + 1]

    if (arg === '--source' && next) {
      options.sourceUrl = next
      i += 1
    } else if (arg === '--out' && next) {
      options.outputPath = next
      i += 1
    } else if (arg === '--set' && next) {
      options.setNumber = Number(next)
      i += 1
    } else if (/^\d+$/.test(arg)) {
      options.setNumber = Number(arg)
    } else {
      throw new Error(`Unknown or incomplete argument: ${arg}`)
    }
  }

  return options
}

function selectSet(tftData, requestedSetNumber) {
  const sets = tftData.sets ?? {}
  const setNumbers = Object.keys(sets)
    .map(Number)
    .filter(Number.isFinite)
    .sort((left, right) => left - right)

  const setNumber = requestedSetNumber ?? setNumbers[setNumbers.length - 1]
  const selectedSet = sets[String(setNumber)]

  if (!selectedSet) {
    throw new Error(`TFT set ${setNumber} was not found. Available sets: ${setNumbers.join(', ')}`)
  }

  return { setNumber, selectedSet }
}

function normalizeTraitName(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : ''
}

function extractChampionTraits(champions) {
  const output = {}

  for (const champion of champions ?? []) {
    if (!champion?.apiName) continue

    const traits = [...new Set((champion.traits ?? []).map(normalizeTraitName).filter(Boolean))]
    if (traits.length === 0) continue

    output[champion.apiName] = traits.sort((left, right) => left.localeCompare(right))
  }

  return Object.fromEntries(Object.entries(output).sort(([left], [right]) => left.localeCompare(right)))
}

function extractChampionCosts(champions) {
  const output = {}

  for (const champion of champions ?? []) {
    if (!champion?.apiName) continue

    const cost = Number(champion.cost)
    if (!Number.isFinite(cost)) continue

    output[champion.apiName] = cost
  }

  return Object.fromEntries(Object.entries(output).sort(([left], [right]) => left.localeCompare(right)))
}

function extractTraitBreakpoints(traits) {
  const output = {}

  for (const trait of traits ?? []) {
    const name = normalizeTraitName(trait?.name)
    if (!name) continue

    const breakpoints = [...new Set(
      (trait.effects ?? [])
        .map(effect => Number(effect?.minUnits))
        .filter(value => Number.isFinite(value) && value > 0),
    )].sort((left, right) => left - right)

    if (breakpoints.length > 0) {
      output[name] = breakpoints
    }
  }

  return Object.fromEntries(Object.entries(output).sort(([left], [right]) => left.localeCompare(right)))
}

function stripHtml(value) {
  return value
    .replace(/<[^>]*>/g, ' ')
    .replace(/\{\{[^}]*\}\}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

// Set 17: "The holder gains the X trait" in the description. Set 18 (UE5): empty description,
// so fall back to the display name "X Emblem" when X is a trait of the set.
function extractGrantedTraitFromItem(item, traitDisplayNames) {
  const desc = stripHtml(item?.desc ?? '')
  const match = desc.match(/\bholder gains the ([^.]+?) trait\b/i)
  if (match) return normalizeTraitName(match[1])

  const nameMatch = normalizeTraitName(item?.name).match(/^(.+) Emblem$/)
  return nameMatch && traitDisplayNames.has(nameMatch[1]) ? nameMatch[1] : ''
}

// Set 18 ids use the UE5 data-asset form: DA_18_Ornn, DA_Riftbeast18, DA_18_EmblemCoven
function isSetApiName(apiName, setNumber) {
  return apiName.startsWith(`TFT${setNumber}_`)
    || apiName.startsWith(`DA_${setNumber}_`)
    || (apiName.startsWith('DA_') && new RegExp(`\\D${setNumber}(?:_|$)`).test(apiName))
}

function extractTraitNames(traits) {
  const output = {}
  for (const trait of traits ?? []) {
    const name = normalizeTraitName(trait?.name)
    if (trait?.apiName && name) output[trait.apiName] = name
  }
  return Object.fromEntries(Object.entries(output).sort(([left], [right]) => left.localeCompare(right)))
}

function extractChampionNames(champions) {
  const output = {}
  for (const champion of champions ?? []) {
    const name = normalizeTraitName(champion?.name)
    if (champion?.apiName && name && (champion.traits ?? []).length > 0) output[champion.apiName] = name
  }
  return Object.fromEntries(Object.entries(output).sort(([left], [right]) => left.localeCompare(right)))
}

// Form variants such as "Lux (Blossom)" count as the base champion "Lux" for checks
function extractChampionAliases(championNames) {
  const idsByName = new Map(Object.entries(championNames).map(([apiName, name]) => [name, apiName]))
  const output = {}
  for (const [apiName, name] of Object.entries(championNames)) {
    const variantMatch = name.match(/^(.+) \([^)]+\)$/)
    const baseId = variantMatch ? idsByName.get(variantMatch[1]) : undefined
    if (baseId && baseId !== apiName) output[apiName] = baseId
  }
  return Object.fromEntries(Object.entries(output).sort(([left], [right]) => left.localeCompare(right)))
}

function extractIconAlias(item) {
  const icon = typeof item?.icon === 'string' ? item.icon : ''
  const basename = path.basename(icon)
  const withoutSetSuffix = basename.replace(/\.TFT_Set\d+\.tex$/i, '')
  return withoutSetSuffix || ''
}

function extractItemGrantedTraits(items, setNumber, traitDisplayNames) {
  const output = {}

  for (const item of items ?? []) {
    if (typeof item?.apiName !== 'string' || !isSetApiName(item.apiName, setNumber)) continue

    const grantedTrait = extractGrantedTraitFromItem(item, traitDisplayNames)
    if (!grantedTrait) continue

    const traits = [grantedTrait]
    const aliases = [item.apiName, extractIconAlias(item)].filter(Boolean)

    for (const alias of aliases) {
      output[alias] = traits
    }
  }

  return Object.fromEntries(Object.entries(output).sort(([left], [right]) => left.localeCompare(right)))
}

async function fetchJson(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Failed to fetch ${url}: ${response.status} ${response.statusText}`)
  return response.json()
}

function sortObject(object) {
  return Object.fromEntries(Object.entries(object).sort(([left], [right]) => left.localeCompare(right)))
}

// CommunityDragon en_us.json (Sets up to 18)
function readCommunityDragonSet(tftData, requestedSetNumber) {
  const { setNumber, selectedSet } = selectSet(tftData, requestedSetNumber)
  const traitNames = extractTraitNames(selectedSet.traits)
  const championNames = extractChampionNames(selectedSet.champions)
  return {
    setNumber,
    setName: selectedSet.name,
    champions: extractChampionTraits(selectedSet.champions),
    championCosts: extractChampionCosts(selectedSet.champions),
    traitBreakpoints: extractTraitBreakpoints(selectedSet.traits),
    traitNames,
    championNames,
    championAliases: extractChampionAliases(championNames),
    items: extractItemGrantedTraits(tftData.items, setNumber, new Set(Object.values(traitNames))),
  }
}

// Two shop champions with the same name (Set 19: K/DA Akali and True Damage Akali) get their
// first trait appended, so check names stay unique: "Akali (K/DA)", "Akali (True Damage)"
function buildMetaTftChampionNames(shopUnits) {
  const countByName = new Map()
  for (const unit of shopUnits) countByName.set(unit.name, (countByName.get(unit.name) ?? 0) + 1)

  const output = {}
  for (const unit of shopUnits) {
    const name = normalizeTraitName(unit.name)
    output[unit.apiName] = countByName.get(unit.name) > 1 ? `${name} (${normalizeTraitName(unit.traits[0])})` : name
  }
  return sortObject(output)
}

// Every id the client may write for a shop champion resolves to its apiName:
// - its own asset names (DA_19_Ahri is also written as DA_Ahri19; DA_Rell19_3StarHorse, ...);
// - non-shop forms with the same name or no name (Seraphine Rising Star/Superstar, Elise spider,
//   Nidalee cougar, Shyvana dragon, DA_Rakan19_UniqueTraitHistoryOverride).
// Units with another name (Bard's Meeps, Baron Nashor's instruments) stay separate.
function buildMetaTftChampionAliases(units, shopUnits) {
  const output = {}
  const shopIds = new Set(shopUnits.map(unit => unit.apiName))
  const add = (alias, apiName) => {
    if (alias && alias !== apiName && !shopIds.has(alias)) output[alias] = apiName
  }

  for (const unit of shopUnits) {
    for (const assetName of unit.assetNames ?? []) add(assetName, unit.apiName)
  }

  const shopUnitsByName = new Map()
  for (const unit of shopUnits) {
    shopUnitsByName.set(unit.name, [...(shopUnitsByName.get(unit.name) ?? []), unit])
  }

  for (const unit of units) {
    if (unit?.shopUnit === true || !unit?.apiName) continue
    const ids = [unit.apiName, ...(unit.assetNames ?? [])]
    const sameName = unit.name ? shopUnitsByName.get(unit.name) ?? [] : []
    const byPrefix = shopUnits.find(shopUnit => (
      (!unit.name || unit.name === shopUnit.name) && ids.some(id => id.startsWith(`${shopUnit.apiName}_`))
    ))
    const base = byPrefix ?? (sameName.length === 1 ? sameName[0] : undefined)
    if (!base) continue
    for (const id of ids) add(id, base.apiName)
  }

  return sortObject(output)
}

// Traits whose only effect starts at 0 units (Set 19 Beach Pop) count as active with one unit
function buildMetaTftTraits(traits, shopTraitNames) {
  return traits.map((trait) => {
    const effects = trait.effects ?? []
    const onlyZero = effects.length > 0 && effects.every(effect => Number(effect?.minUnits) === 0)
    if (!onlyZero || !shopTraitNames.has(normalizeTraitName(trait.name))) return trait
    return { ...trait, effects: [{ minUnits: 1 }] }
  })
}

// Emblems name their trait in associatedTraits. The item id is the apiName; the icon
// T_Prodigy19_Emblem also yields DA_Prodigy19_Emblem for emblems with a placeholder apiName.
function buildMetaTftItems(items, traitNames) {
  const output = {}
  for (const item of items ?? []) {
    if (!/ Emblem$/.test(normalizeTraitName(item?.name))) continue
    const traits = (item.associatedTraits ?? []).map(apiName => traitNames[apiName]).filter(Boolean)
    if (traits.length !== 1) continue

    const iconMatch = typeof item.icon === 'string' ? item.icon.match(/^T_(.+_Emblem)$/) : null
    for (const alias of [item.apiName, iconMatch ? `DA_${iconMatch[1]}` : '']) {
      if (alias) output[alias] = traits
    }
  }
  return sortObject(output)
}

// Forms named <apiName>_<Trait> gain that trait on top of the base traits. Set 19 Sona (Producer):
// "choose a band to feature, gaining their trait" -> DA_Sona19_Pentakill counts as Pentakill.
// board.ts reads these form entries before falling back to the canonical champion.
function buildMetaTftFormTraits(shopUnits, traitNames, setNumber) {
  const output = {}
  for (const unit of shopUnits) {
    const baseTraits = unit.traits.map(normalizeTraitName)
    for (const assetName of unit.assetNames ?? []) {
      if (!assetName.startsWith(`${unit.apiName}_`)) continue
      const suffix = assetName.slice(unit.apiName.length + 1)
      const formTrait = traitNames[`DA_${suffix}${setNumber}`]
      if (!formTrait || baseTraits.includes(formTrait)) continue
      output[assetName] = [...baseTraits, formTrait].sort((left, right) => left.localeCompare(right))
    }
  }
  return output
}

function readMetaTftSet(tftData, setNumber) {
  const units = tftData.units ?? []
  const shopUnits = units.filter(unit => unit?.shopUnit === true && unit.apiName && (unit.traits ?? []).length > 0)
  const shopTraitNames = new Set(shopUnits.flatMap(unit => unit.traits.map(normalizeTraitName)))
  const traits = buildMetaTftTraits(tftData.traits ?? [], shopTraitNames)
  const traitNames = extractTraitNames(traits)

  return {
    setNumber,
    setName: tftData._metadata?.setName ?? `Set ${setNumber}`,
    release: tftData._metadata?.release,
    champions: sortObject({ ...extractChampionTraits(shopUnits), ...buildMetaTftFormTraits(shopUnits, traitNames, setNumber) }),
    championCosts: extractChampionCosts(shopUnits),
    traitBreakpoints: extractTraitBreakpoints(traits),
    traitNames,
    championNames: buildMetaTftChampionNames(shopUnits),
    championAliases: buildMetaTftChampionAliases(units, shopUnits),
    items: buildMetaTftItems(tftData.items, traitNames),
    shopUnits,
  }
}

// MetaTFT is unofficial: its shop champions must match Data Dragon's ids, names and costs
async function verifyAgainstDataDragon(shopUnits) {
  const [version] = await fetchJson(DDRAGON_VERSIONS_URL)
  const ddragon = (await fetchJson(ddragonChampionUrl(version))).data ?? {}
  const problems = []
  const shopIds = new Set(shopUnits.map(unit => unit.apiName))

  for (const id of Object.keys(ddragon)) {
    if (!shopIds.has(id)) problems.push(`${id} is in Data Dragon only`)
  }
  for (const unit of shopUnits) {
    const entry = ddragon[unit.apiName]
    if (!entry) problems.push(`${unit.apiName} is in MetaTFT only`)
    else if (entry.name !== unit.name || Number(entry.cost) !== Number(unit.cost)) {
      problems.push(`${unit.apiName}: Data Dragon ${entry.name}/${entry.cost}, MetaTFT ${unit.name}/${unit.cost}`)
    }
  }

  if (problems.length > 0) {
    throw new Error(`MetaTFT does not match Data Dragon ${version}:\n${problems.join('\n')}`)
  }
  return version
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const useMetaTft = options.sourceUrl === METATFT_SOURCE
  if (useMetaTft && options.setNumber === null) throw new Error('--source metatft needs a set number')

  const sourceUrl = useMetaTft ? metaTftUrl(options.setNumber) : options.sourceUrl
  const tftData = await fetchJson(sourceUrl)
  const data = useMetaTft ? readMetaTftSet(tftData, options.setNumber) : readCommunityDragonSet(tftData, options.setNumber)
  const ddragonVersion = useMetaTft ? await verifyAgainstDataDragon(data.shopUnits) : undefined

  const output = {
    metadata: {
      source: sourceUrl,
      ...(data.release ? { release: data.release } : {}),
      ...(ddragonVersion ? { verifiedWithDataDragon: ddragonVersion } : {}),
      setNumber: data.setNumber,
      setName: data.setName,
      // Shop champions only; form entries such as DA_Sona19_Pentakill are counted apart
      championCount: Object.keys(data.championNames).length,
      championFormCount: Object.keys(data.champions).filter(id => data.championNames[id] === undefined).length,
      championCostCount: Object.keys(data.championCosts).length,
      traitBreakpointCount: Object.keys(data.traitBreakpoints).length,
      itemAliasCount: Object.keys(data.items).length,
    },
    champions: data.champions,
    championCosts: data.championCosts,
    traitBreakpoints: data.traitBreakpoints,
    traitNames: data.traitNames,
    championNames: data.championNames,
    championAliases: data.championAliases,
    items: data.items,
  }

  await mkdir(path.dirname(options.outputPath), { recursive: true })
  await writeFile(options.outputPath, `${JSON.stringify(output, null, 2)}\n`, 'utf8')

  console.log(`Imported TFT set ${data.setNumber} (${data.setName}) from ${sourceUrl}`)
  if (ddragonVersion) console.log(`Shop champions match Data Dragon ${ddragonVersion}`)
  console.log(`Champion aliases: ${Object.keys(data.championAliases).length}`)
  console.log(`Champions with traits: ${output.metadata.championCount} (+${output.metadata.championFormCount} forms)`)
  console.log(`Champions with costs: ${output.metadata.championCostCount}`)
  console.log(`Traits with breakpoints: ${output.metadata.traitBreakpointCount}`)
  console.log(`Trait-granting item aliases: ${output.metadata.itemAliasCount}`)
  console.log(`Wrote ${options.outputPath}`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
