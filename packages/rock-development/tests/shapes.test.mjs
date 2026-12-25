import test from 'node:test'
import assert from 'node:assert/strict'
import {centre, circle, metresBetween, outerRing, parseGpx, thin} from '../src/shapes.ts'

test('a GPX track is read in order, and a route only when there is no track', () => {
  const gpx = `<gpx><wpt lat="1" lon="1"/><trk><trkseg>
    <trkpt lat="40.1000001" lon="-8.2"><ele>3</ele></trkpt><trkpt lon='-8.21' lat='40.11'/>
    <trkpt lat="91" lon="0"/><trkpt lat="x" lon="0"/></trkseg></trk><rte><rtept lat="2" lon="2"/></rte></gpx>`
  assert.deepEqual(parseGpx(gpx), [[-8.2, 40.1000001], [-8.21, 40.11]])
  assert.deepEqual(parseGpx('<gpx><rte><rtept lat="2" lon="3"/><rtept lat="2.5" lon="3"/></rte></gpx>'), [[3, 2], [3, 2.5]])
  assert.deepEqual(parseGpx('<gpx><wpt lat="1" lon="1"/></gpx>'), [])
})

test('an outline is labelled at its centroid and a line at the mean of its points', () => {
  assert.deepEqual(centre({type:'Polygon', coordinates:[[[0, 0], [2, 0], [2, 2], [0, 2], [0, 0]]]}), [1, 1])
  assert.deepEqual(centre({type:'LineString', coordinates:[[0, 0], [2, 4]]}), [1, 2])
  assert.deepEqual(centre({type:'Point', coordinates:[5, 6]}), [5, 6])
})

test('a search radius is drawn as a closed ring of that radius, also far from the equator', () => {
  for (const center of [[-8, 40], [150, -34], [20, 69]]) {
    const ring = circle(center, 120).coordinates[0]
    assert.equal(ring.length, 49)
    assert.deepEqual(ring[0], ring.at(-1))
    for (const point of ring) assert.ok(Math.abs(metresBetween(center, point) - 120) < 0.5)
  }
})

test('editing starts from the largest part of a footprint', () => {
  const small = [[[0, 0], [1, 0], [1, 1], [0, 0]]], large = [[[10, 10], [14, 10], [14, 14], [10, 14], [10, 10]]]
  assert.deepEqual(outerRing({type:'MultiPolygon', coordinates:[small, large]}), {type:'Polygon', coordinates:large})
  assert.equal(outerRing(null), null)
})

test('a recorded track drops standing noise but keeps its end', () => {
  const step = 0.00001 // about 1.1 m of latitude
  const points = Array.from({length:21}, (_, i) => [0, i * step])
  const kept = thin(points, 5)
  assert.deepEqual(kept[0], [0, 0])
  assert.deepEqual(kept.at(-1), points.at(-1))
  assert.ok(kept.length >= 5 && kept.length <= 6)
})
