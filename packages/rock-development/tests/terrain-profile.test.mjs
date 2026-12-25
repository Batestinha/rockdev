import test from 'node:test'
import assert from 'node:assert/strict'
import {between, chart, destination, elevationAt, fallBearing, groundResolution, lineLength, measures, nearestStation, sampleProfile, sectionThrough,
  sectionZoom, stationCount, stations, terrarium, tilePoint, tilesFor} from '../src/terrain-profile.ts'
import {metresBetween} from '../src/shapes.ts'

const encode = height => { const v = height + 32768; return [Math.floor(v / 256), Math.floor(v) % 256, Math.round((v - Math.floor(v)) * 256) % 256, 255] }
/** A tile reader over a made-up ground: height is a function of position, sampled at pixel centres. */
const ground = (zoom, size, height) => (x, y) => {
  const data = new Uint8ClampedArray(size * size * 4), n = 2 ** zoom
  for (let row = 0; row < size; row++) for (let column = 0; column < size; column++) {
    const tx = x + (column + .5) / size, ty = y + (row + .5) / size
    const lon = tx / n * 360 - 180, lat = Math.atan(Math.sinh(Math.PI * (1 - 2 * ty / n))) * 180 / Math.PI
    const value = height(lon, lat)
    data.set(value === null ? [0, 0, 0, 0] : encode(value), (row * size + column) * 4)
  }
  return {size, data}
}
const here = [-8.9, 38.5]

test('terrarium pixels are heights, and empty pixels are not ground', () => {
  assert.equal(terrarium(...encode(412.5)), 412.5)
  assert.equal(terrarium(...encode(-3)), -3)
  assert.equal(terrarium(0, 0, 0), null)
  assert.equal(terrarium(128, 10, 0, 0), null)
})

test('a section is centred on its point, has its length, and is sampled end to end', () => {
  const line = sectionThrough(here, 90, 120)
  assert.ok(Math.abs(lineLength(line) - 120) < .2)
  assert.ok(metresBetween(destination(line[0], 90, 60), here) < .2)
  const along = stations(line, 61)
  assert.equal(along.length, 61)
  assert.equal(along[0].distance, 0)
  assert.ok(Math.abs(along.at(-1).distance - lineLength(line)) < 1e-9)
  assert.ok(Math.abs(along[30].distance - 60) < .2)
  // A bent line keeps its stations on its legs.
  const bent = [here, destination(here, 0, 50), destination(destination(here, 0, 50), 90, 50)]
  const corner = stations(bent, 101)[50]
  assert.ok(metresBetween(corner.point, bent[1]) < .6)
  assert.deepEqual(stations([here], 5), [])
  assert.equal(stationCount(120, 2), 61)
  assert.equal(stationCount(5000, 1), 400)
  assert.equal(stationCount(1, 30), 2)
})

test('the zoom is the finest the source has that keeps the section on a few tiles', () => {
  const line = sectionThrough(here, 45, 500)
  assert.equal(sectionZoom(line, {minzoom:8, maxzoom:15}), 15)
  const long = sectionThrough(here, 90, 60000)
  const zoom = sectionZoom(long, {minzoom:8, maxzoom:15}, 6)
  assert.ok(zoom < 15 && tilesFor(long, zoom).length <= 6 && tilesFor(long, zoom + 1).length > 6)
  assert.ok(groundResolution(38.5, 15, 256) > 3.7 && groundResolution(38.5, 15, 256) < 3.8)
})

test('a planar slope is read back exactly: profile, steepest stretch, fall line and what lies between two cursors', () => {
  const zoom = 16, size = 256
  // Falls one metre for every two metres eastwards: 26.57 degrees, facing east.
  const metresEast = lon => (lon - here[0]) * 40075016.686 / 360 * Math.cos(38.5 * Math.PI / 180)
  const read = ground(zoom, size, lon => 300 - metresEast(lon) / 2)
  const cache = new Map(), tile = (x, y) => { const key = x + '/' + y; if (!cache.has(key)) cache.set(key, read(x, y)); return cache.get(key) }
  assert.ok(Math.abs(elevationAt(here, zoom, tile) - 300) < .4)
  assert.ok(Math.abs(fallBearing(here, 10, point => elevationAt(point, zoom, tile)) - 90) < 2)
  const line = sectionThrough(here, 90, 100)
  const samples = sampleProfile(line, zoom, stationCount(100, groundResolution(38.5, zoom, size)), tile)
  const summary = measures(samples)
  assert.equal(summary.known, 1)
  assert.ok(Math.abs(summary.endToEnd + 50) < 1)
  assert.ok(Math.abs(summary.highest - 325) < 1 && Math.abs(summary.lowest - 275) < 1)
  assert.ok(Math.abs(summary.steepest.degrees - 26.57) < 6)
  assert.ok(Math.abs(summary.step.heightMetres - 5) < 1.2 && summary.step.to - summary.step.from <= 10)
  const cut = between(samples[0], samples.at(-1))
  assert.ok(Math.abs(cut.distanceMetres - 100) < .5 && Math.abs(cut.degrees - 26.57) < .6 && cut.heightMetres < 0)
  assert.ok(Math.abs(cut.directMetres - Math.hypot(100, 50)) < 1)
  const nearest = nearestStation(samples, here)
  assert.ok(Math.abs(samples[nearest.index].distance - 50) < 2 && nearest.offsetMetres < 2)
  // Flat ground has no fall line.
  const flat = ground(zoom, size, () => 120), flatTile = (x, y) => flat(x, y)
  assert.equal(fallBearing(here, 10, point => elevationAt(point, zoom, flatTile)), null)
})

test('missing ground stays missing: a gap in the profile, a smaller known share, no invented heights', () => {
  const zoom = 16, metresEast = lon => (lon - here[0]) * 40075016.686 / 360 * Math.cos(38.5 * Math.PI / 180)
  const read = ground(zoom, 256, lon => Math.abs(metresEast(lon)) < 15 ? null : 200)
  const samples = sampleProfile(sectionThrough(here, 90, 100), zoom, 51, (x, y) => read(x, y))
  assert.equal(samples[25].elevation, null)
  const summary = measures(samples)
  assert.ok(summary.known > .6 && summary.known < .8)
  assert.ok(Math.abs(summary.highest - 200) < 1e-6 && Math.abs(summary.lowest - 200) < 1e-6)
  assert.equal(between(samples[0], samples[25]), null)
  const drawn = chart(samples, 600, 220)
  assert.equal(drawn.runs.length, 2)
  // No tile at all: nothing is known, and nothing is drawn.
  const none = sampleProfile(sectionThrough(here, 90, 100), zoom, 11, () => null)
  assert.equal(measures(none).known, 0)
  assert.equal(measures(none).steepest, null)
  assert.equal(chart(none, 600, 220), null)
})

test('the chart says how much taller it is drawn than the ground', () => {
  const samples = [0, 50, 100].map((distance, index) => ({distance, point:here, elevation:100 + index * 5}))
  const drawn = chart(samples, 600, 220)
  assert.ok(drawn.exaggeration > 2)
  assert.ok(drawn.x(0) === 52 && Math.abs(drawn.x(100) - 586) < 1e-9)
  assert.ok(drawn.y(110) < drawn.y(100))
  assert.deepEqual(tilePoint([0, 0], 1), [1, 1])
})
