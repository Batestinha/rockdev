import {useContext, useEffect} from 'react'
import {MapCanvasContext, type CanvasRequest} from '@rock/contract'

/**
 * Borrow Explore's map canvas for one drawing while the calling tool is open. The drawing survives re-renders and
 * updated snapping lines; it ends when the tool closes or asks for another drawing.
 */
export function useDrawing(request: CanvasRequest | null) {
  const canvas = useContext(MapCanvasContext)
  const {available, start, stop} = canvas
  const id = request?.id ?? null
  useEffect(() => {
    if (!request || !available) return
    start(request)
    return () => stop(request.id)
  // The request's identity is its id; its other fields are refreshed below without ending the drawing.
  }, [id, available, start, stop])
  const context = JSON.stringify([request?.label, request?.snap?.length, request?.reference])
  useEffect(() => { if (request && available) start(request) }, [context])
  return {canvas, drawing: id !== null && canvas.drawing?.id === id ? canvas.drawing : null}
}
