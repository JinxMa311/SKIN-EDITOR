import React, { useEffect, useRef, useState, useCallback } from 'react';

const GRID_SIZE = 64;
const BYTES_PER_PIXEL = 4;
const BUFFER_SIZE = GRID_SIZE * GRID_SIZE * BYTES_PER_PIXEL;
const MAX_HISTORY = 50;

function hexToRgba(hex) {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((ch) => ch + ch)
          .join('')
      : clean;
  const num = parseInt(full, 16);
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
    a: 255,
  };
}

// Yields integer [x, y] points along a straight line from (x0, y0) to (x1, y1)
function getLinePoints(x0, y0, x1, y1) {
  const points = [];
  let cx = x0;
  let cy = y0;
  const dx = Math.abs(x1 - x0);
  const dy = Math.abs(y1 - y0);
  const sx = x0 < x1 ? 1 : -1;
  const sy = y0 < y1 ? 1 : -1;
  let err = dx - dy;

  while (true) {
    points.push([cx, cy]);
    if (cx === x1 && cy === y1) break;
    const e2 = 2 * err;
    if (e2 > -dy) {
      err -= dy;
      cx += sx;
    }
    if (e2 < dx) {
      err += dx;
      cy += sy;
    }
  }
  return points;
}

function createInitialBuffer() {
  const buf = new Uint8ClampedArray(BUFFER_SIZE);
  // Subtle checkerboard or soft starter tint so empty pixels are easy to see
  for (let y = 0; y < GRID_SIZE; y++) {
    for (let x = 0; x < GRID_SIZE; x++) {
      const idx = (y * GRID_SIZE + x) * BYTES_PER_PIXEL;
      const isLight = (x + y) % 2 === 0;
      buf[idx] = isLight ? 235 : 215;
      buf[idx + 1] = isLight ? 238 : 220;
      buf[idx + 2] = isLight ? 242 : 226;
      buf[idx + 3] = 255;
    }
  }
  return buf;
}

export default function PixelCanvas64({
  displaySize = 512,
  initialColor = '#3b82f6',
}) {
  const canvasRef = useRef(null);
  const pixelBufferRef = useRef(createInitialBuffer());
  const undoStackRef = useRef([]);
  const isDrawingRef = useRef(false);
  const lastPointRef = useRef(null);
  const strokeModifiedRef = useRef(false);

  const [tool, setTool] = useState('brush'); // 'brush' | 'eraser'
  const [color, setColor] = useState(initialColor);
  const [showGrid, setShowGrid] = useState(true);
  const [canUndo, setCanUndo] = useState(false);
  const [hoverCoord, setHoverCoord] = useState(null);

  const syncUndoState = useCallback(() => {
    setCanUndo(undoStackRef.current.length > 0);
  }, []);

  const renderCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    ctx.imageSmoothingEnabled = false;

    const imageData = ctx.createImageData(GRID_SIZE, GRID_SIZE);
    imageData.data.set(pixelBufferRef.current);

    // Draw at 1:1 native 64x64 onto an offscreen-style step, then scale cleanly
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = GRID_SIZE;
    tempCanvas.height = GRID_SIZE;
    const tempCtx = tempCanvas.getContext('2d');
    tempCtx.putImageData(imageData, 0, 0);

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(tempCanvas, 0, 0, canvas.width, canvas.height);

    if (showGrid) {
      const cellSize = canvas.width / GRID_SIZE;
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.14)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let i = 1; i < GRID_SIZE; i++) {
        const pos = Math.round(i * cellSize) + 0.5;
        ctx.moveTo(pos, 0);
        ctx.lineTo(pos, canvas.height);
        ctx.moveTo(0, pos);
        ctx.lineTo(canvas.width, pos);
      }
      ctx.stroke();
    }
  }, [showGrid]);

  useEffect(() => {
    renderCanvas();
  }, [renderCanvas]);

  const getPixelCoords = (e) => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const relX = (e.clientX - rect.left) / rect.width;
    const relY = (e.clientY - rect.top) / rect.height;

    const x = Math.floor(relX * GRID_SIZE);
    const y = Math.floor(relY * GRID_SIZE);

    if (x < 0 || x >= GRID_SIZE || y < 0 || y >= GRID_SIZE) {
      return null;
    }
    return [x, y];
  };

  const paintPoint = (x, y) => {
    const buf = pixelBufferRef.current;
    const idx = (y * GRID_SIZE + x) * BYTES_PER_PIXEL;

    let nextRgba;
    if (tool === 'eraser') {
      // For a Minecraft base layer you may want a default opaque fill instead of alpha 0
      nextRgba = { r: 235, g: 238, b: 242, a: 255 };
    } else {
      nextRgba = hexToRgba(color);
    }

    if (
      buf[idx] === nextRgba.r &&
      buf[idx + 1] === nextRgba.g &&
      buf[idx + 2] === nextRgba.b &&
      buf[idx + 3] === nextRgba.a
    ) {
      return false;
    }

    buf[idx] = nextRgba.r;
    buf[idx + 1] = nextRgba.g;
    buf[idx + 2] = nextRgba.b;
    buf[idx + 3] = nextRgba.a;
    return true;
  };

  const applyStrokeSegment = (fromPt, toPt) => {
    const points = fromPt
      ? getLinePoints(fromPt[0], fromPt[1], toPt[0], toPt[1])
      : [toPt];

    let changed = false;
    for (const [px, py] of points) {
      if (paintPoint(px, py)) {
        changed = true;
      }
    }
    if (changed) {
      strokeModifiedRef.current = true;
      renderCanvas();
    }
  };

  const handlePointerDown = (e) => {
    e.preventDefault();
    const pt = getPixelCoords(e);
    if (!pt) return;

    // Snapshot before mutating the buffer for this stroke
    undoStackRef.current.push(new Uint8ClampedArray(pixelBufferRef.current));
    if (undoStackRef.current.length > MAX_HISTORY) {
      undoStackRef.current.shift();
    }
    strokeModifiedRef.current = false;

    e.currentTarget.setPointerCapture(e.pointerId);
    isDrawingRef.current = true;
    lastPointRef.current = pt;

    applyStrokeSegment(null, pt);
  };

  const handlePointerMove = (e) => {
    const pt = getPixelCoords(e);
    setHoverCoord(pt);

    if (!isDrawingRef.current || !pt) return;
    applyStrokeSegment(lastPointRef.current, pt);
    lastPointRef.current = pt;
  };

  const finishStroke = () => {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;
    lastPointRef.current = null;

    // Discard the snapshot if no pixels actually changed
    if (!strokeModifiedRef.current) {
      undoStackRef.current.pop();
    }
    strokeModifiedRef.current = false;
    syncUndoState();
  };

  const handleUndo = useCallback(() => {
    const prev = undoStackRef.current.pop();
    if (!prev) return;
    pixelBufferRef.current = prev;
    syncUndoState();
    renderCanvas();
  }, [renderCanvas, syncUndoState]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        handleUndo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleUndo]);

  return (
    <div className="d-flex flex-column gap-3">
      <div
        className="d-flex flex-wrap align-items-center gap-2"
        role="toolbar"
        aria-label="Pixel canvas tools"
      >
        <button
          type="button"
          className={`btn btn-sm ${tool === 'brush' ? 'btn-primary' : 'btn-outline-secondary'}`}
          aria-pressed={tool === 'brush'}
          onClick={() => setTool('brush')}
        >
          Brush
        </button>

        <button
          type="button"
          className={`btn btn-sm ${tool === 'eraser' ? 'btn-primary' : 'btn-outline-secondary'}`}
          aria-pressed={tool === 'eraser'}
          onClick={() => setTool('eraser')}
        >
          Eraser
        </button>

        <label className="d-flex align-items-center gap-1 ms-1">
          <span className="small">Color</span>
          <input
            type="color"
            value={color}
            onChange={(e) => {
              setColor(e.target.value);
              setTool('brush');
            }}
            aria-label="Brush color"
          />
        </label>

        <button
          type="button"
          className="btn btn-sm btn-outline-secondary"
          aria-pressed={showGrid}
          onClick={() => setShowGrid((g) => !g)}
        >
          Grid
        </button>

        <button
          type="button"
          className="btn btn-sm btn-outline-dark ms-auto"
          onClick={handleUndo}
          disabled={!canUndo}
          aria-label="Undo last stroke"
        >
          Undo (Ctrl+Z)
        </button>
      </div>

      <div>
        <canvas
          ref={canvasRef}
          width={displaySize}
          height={displaySize}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
          onPointerLeave={() => setHoverCoord(null)}
          aria-label="64 by 64 Minecraft skin pixel canvas"
          style={{
            width: `${displaySize}px`,
            height: `${displaySize}px`,
            maxWidth: '100%',
            aspectRatio: '1 / 1',
            imageRendering: 'pixelated',
            touchAction: 'none',
            cursor: 'crosshair',
            border: '1px solid #495057',
            display: 'block',
          }}
        />
      </div>

      <div
        className="small text-muted"
        aria-live="polite"
        style={{ fontVariantNumeric: 'tabular-nums' }}
      >
        {hoverCoord
          ? `Pixel: (${hoverCoord[0]}, ${hoverCoord[1]})`
          : 'Hover canvas to inspect coordinates'}
      </div>
    </div>
  );
}
