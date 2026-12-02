import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

// Downloads champion portraits and trait icons for every champion and trait used by the
// location catalog. Run after `npm run generate:locations`. Sets imported from MetaTFT (Set 19+)
// take their icons from the Data Dragon version recorded in traits.json.
const DEFAULT_SOURCE_URL = 'https://raw.communitydragon.org/latest/cdragon/tft/en_us.json'
const GAME_ASSET_BASE_URL = 'https://raw.communitydragon.org/latest/game/'
const TRAITS_PATH = 'src/data/traits.json'
const CATALOG_PATH = 'src/data/location-catalog.json'
const MANIFEST_PATH = 'src/data/tft-icons.json'
const PUBLIC_DIR = 'public'
const ICON_DIR = 'assets/tft'

function parseArgs(argv) {
  const options = { sourceUrl: DEFAULT_SOURCE_URL }
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--source' && argv[i + 1]) {
      options.sourceUrl = argv[i + 1]
      i += 1
    } else {
      throw new Error(`Unknown or incomplete argument: ${argv[i]}`)
    }
  }
  return options
}

// CommunityDragon serves .tex textures converted to .png under the lowercase game path
function toAssetUrl(texturePath) {
  return GAME_ASSET_BASE_URL + texturePath.toLowerCase().replace(/\.(tex|dds)$/, '.png')
}

function toFileName(apiName) {
  return `${apiName.toLowerCase().replace(/[^a-z0-9]+/g, '_')}.png`
}

async function readJson(filePath) {
  return JSON.parse(await readFile(filePath, 'utf8'))
}

async function download(url, outputPath) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Failed to fetch ${url}: ${response.status} ${response.statusText}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  await writeFile(outputPath, bytes)
  return bytes.length
}

async function fetchJson(url) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Failed to fetch ${url}: ${response.status} ${response.statusText}`)
  return response.json()
}

// Sets up to 18: CommunityDragon textures
async function readCommunityDragonIcons(sourceUrl, setNumber) {
  const selectedSet = (await fetchJson(sourceUrl)).sets?.[String(setNumber)]
  if (!selectedSet) throw new Error(`TFT set ${setNumber} was not found in ${sourceUrl}`)
  const championsByApiName = new Map(selectedSet.champions.map(champion => [champion.apiName, champion]))
  const traitsByDisplayName = new Map(selectedSet.traits.map(trait => [trait.name, trait]))

  return {
    source: sourceUrl,
    championIconUrl: (championId) => {
      const texture = championsByApiName.get(championId)?.tileIcon
      return texture && texture !== 'None' ? toAssetUrl(texture) : null
    },
    traitIcon: (traitName) => {
      const trait = traitsByDisplayName.get(traitName)
      return trait?.icon ? { apiName: trait.apiName, url: toAssetUrl(trait.icon) } : null
    },
  }
}

// Set 19+ (data imported from MetaTFT): Riot's Data Dragon has 128x128 champion icons and 32x32
// trait icons, the same sizes as the CommunityDragon ones
async function readDataDragonIcons(version, traitNames) {
  const base = `https://ddragon.leagueoflegends.com/cdn/${version}`
  const champions = (await fetchJson(`${base}/data/en_US/tft-champion.json`)).data ?? {}
  const traits = (await fetchJson(`${base}/data/en_US/tft-trait.json`)).data ?? {}
  const traitApiNamesByDisplayName = new Map(Object.entries(traitNames).map(([apiName, name]) => [name, apiName]))

  return {
    source: `${base}/data/en_US`,
    championIconUrl: (championId) => {
      const icon = champions[championId]?.image?.icon
      return icon ? `${base}/img/tft-champion/${icon}` : null
    },
    traitIcon: (traitName) => {
      const apiName = traitApiNamesByDisplayName.get(traitName)
      const image = apiName ? traits[apiName]?.image?.full : undefined
      return image ? { apiName, url: `${base}/img/tft-trait/${image}` } : null
    },
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2))
  const traitsData = await readJson(TRAITS_PATH)
  const catalog = await readJson(CATALOG_PATH)
  const setNumber = traitsData.metadata.setNumber
  const ddragonVersion = traitsData.metadata.verifiedWithDataDragon
  const sources = ddragonVersion
    ? await readDataDragonIcons(ddragonVersion, traitsData.traitNames ?? {})
    : await readCommunityDragonIcons(options.sourceUrl, setNumber)

  const championIds = [...new Set(catalog
    .filter(location => location.condition.type === 'champion')
    .map(location => location.condition.championId))].sort()
  const traitDisplayNames = [...new Set(catalog
    .filter(location => location.condition.type === 'trait')
    .map(location => location.condition.trait))].sort()

  await rm(path.join(PUBLIC_DIR, ICON_DIR), { recursive: true, force: true })
  await mkdir(path.join(PUBLIC_DIR, ICON_DIR, 'champions'), { recursive: true })
  await mkdir(path.join(PUBLIC_DIR, ICON_DIR, 'traits'), { recursive: true })

  const manifest = { metadata: { source: sources.source, setNumber }, champions: {}, traits: {} }
  let totalBytes = 0

  for (const championId of championIds) {
    const url = sources.championIconUrl(championId)
    if (!url) throw new Error(`No tile icon for champion ${championId}`)
    const relativePath = `${ICON_DIR}/champions/${toFileName(championId)}`
    totalBytes += await download(url, path.join(PUBLIC_DIR, relativePath))
    manifest.champions[championId] = relativePath
  }

  for (const traitName of traitDisplayNames) {
    const icon = sources.traitIcon(traitName)
    if (!icon) throw new Error(`No icon for trait ${traitName}`)
    const relativePath = `${ICON_DIR}/traits/${toFileName(icon.apiName)}`
    totalBytes += await download(icon.url, path.join(PUBLIC_DIR, relativePath))
    manifest.traits[traitName] = relativePath
  }

  await writeFile(MANIFEST_PATH, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')

  console.log(`Set ${setNumber}: ${championIds.length} champion portraits, ${traitDisplayNames.length} trait icons`)
  console.log(`Downloaded ${Math.round(totalBytes / 1024)} KB into ${path.join(PUBLIC_DIR, ICON_DIR)}`)
  console.log(`Wrote ${MANIFEST_PATH}`)
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
