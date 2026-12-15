import React, { useEffect, useRef, useState } from 'react';
import { X, Maximize2, Minimize2, RotateCcw, Camera, Type, AlertTriangle } from 'lucide-react';
import api from '../../services/api';

const RemoteScreen = ({ device, onClose }) => {
  const androidId = device?.android_id;
  const canvasRef = useRef(null);
  const wsRef = useRef(null);
  const closingRef = useRef(false);
  const isCapturingRef = useRef(false);
  const waitTimerRef = useRef(null);

  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fps, setFps] = useState(0);
  const [latency, setLatency] = useState(0);
  const [isCapturing, setIsCapturing] = useState(false);
  const [fitMode, setFitMode] = useState('fit'); // 'fit' | 'actual'
  const [connStatus, setConnStatus] = useState('connecting'); // 'connecting' | 'streaming' | 'disconnected'
  const [errorBanner, setErrorBanner] = useState('');
  const [waitHint, setWaitHint] = useState('');
  const [quality, setQuality] = useState(50);
  const [scale, setScale] = useState(2);
  const [showTextInput, setShowTextInput] = useState(false);
  const [textInputValue, setTextInputValue] = useState('');

  const qualityRef = useRef(50);
  const scaleRef = useRef(2);
  const lastFrameTimeRef = useRef(Date.now());
  const frameCountRef = useRef(0);

  const startWaitingHintTimer = () => {
    if (waitTimerRef.current) clearTimeout(waitTimerRef.current);
    setWaitHint('');
    waitTimerRef.current = setTimeout(() => {
      if (!isCapturingRef.current && !closingRef.current) {
        setWaitHint('等待畫面超時（10 秒內未收到影格），請確認平板已開啟螢幕並點擊「允許」螢幕錄製權限，或點擊「重新連線」。');
      }
    }, 10000);
  };

  const clearWaitingHintTimer = () => {
    if (waitTimerRef.current) {
      clearTimeout(waitTimerRef.current);
      waitTimerRef.current = null;
    }
    setWaitHint('');
  };

  const startScreenCapture = async (q = qualityRef.current, s = scaleRef.current) => {
    if (!androidId) return;
    try {
      setErrorBanner('');
      const resp = await api.startScreenCapture(androidId, q, s);
      console.log('🎬 螢幕截取啟動回應:', resp?.status);
      if (!isCapturingRef.current) {
        startWaitingHintTimer();
      }
    } catch (err) {
      console.error('啟動螢幕截取失敗:', err);
      const msg = err?.response?.data?.detail || err?.message || '未知錯誤';
      setErrorBanner(`無法啟動螢幕控制: ${msg}`);
    }
  };

  const stopScreenCapture = async () => {
    if (!androidId) return;
    clearWaitingHintTimer();
    try {
      await api.stopScreenCapture(androidId);
    } catch (err) {
      console.warn('停止截取指令發送失敗（可能已離線）:', err);
    }
    isCapturingRef.current = false;
    setIsCapturing(false);
  };

  const connectWebSocket = () => {
    if (!androidId) return;
    if (wsRef.current) {
      try { wsRef.current.close(); } catch (_) {}
      wsRef.current = null;
    }

    setConnStatus('connecting');
    setErrorBanner('');
    const wsUrl = api.getScreenStreamWSUrl(androidId);
    const ws = new WebSocket(wsUrl);
    wsRef.current = ws;

    ws.onopen = () => {
      console.log('📡 WebSocket 已連線，開始螢幕截取...');
      setConnStatus('streaming');
      startScreenCapture(qualityRef.current, scaleRef.current);
      try {
        ws.send(JSON.stringify({ type: 'request_frame' }));
      } catch (_) {}
    };

    ws.onmessage = (event) => {
      try {
        const data = JSON.parse(event.data);

        if (data.type === 'screen_frame' && data.image_base64) {
          renderFrame(data.image_base64);
          updateStats(data.timestamp || Date.now());
          clearWaitingHintTimer();
          setErrorBanner('');
          if (!isCapturingRef.current) {
            isCapturingRef.current = true;
            setIsCapturing(true);
          }
        } else if (data.type === 'error') {
          setErrorBanner(data.message || '裝置端螢幕控制發生錯誤');
        }
      } catch (e) {
        console.error('解析 WebSocket 訊息失敗:', e);
      }
    };

    ws.onerror = (error) => {
      console.error('❌ WebSocket 錯誤:', error);
      setErrorBanner('螢幕串流 WebSocket 連線發生錯誤，請嘗試重新連線。');
    };

    ws.onclose = (event) => {
      console.log('🔌 WebSocket 已斷線', event?.code);
      if (!closingRef.current) {
        setConnStatus('disconnected');
        if (event?.code === 1008) {
          setErrorBanner('登入憑證無效或已過期，請重新整理頁面或重新登入。');
        } else {
          setErrorBanner('螢幕串流連線已中斷，請點擊「重新連線」。');
        }
      }
    };
  };

  useEffect(() => {
    if (!androidId) return;
    closingRef.current = false;
    isCapturingRef.current = false;
    setIsCapturing(false);
    setFps(0);
    setLatency(0);

    connectWebSocket();

    const handleFullscreenChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);

    return () => {
      closingRef.current = true;
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      clearWaitingHintTimer();
      stopScreenCapture();
      try { wsRef.current?.close(); } catch (_) {}
      wsRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [androidId]);

  const renderFrame = (base64Image) => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext('2d');
    const img = new Image();

    img.onload = () => {
      if (canvas.width !== img.width) canvas.width = img.width;
      if (canvas.height !== img.height) canvas.height = img.height;
      ctx.drawImage(img, 0, 0);
      frameCountRef.current += 1;
    };

    img.src = `data:image/jpeg;base64,${base64Image}`;
  };

  const updateStats = (timestamp) => {
    const now = Date.now();
    const delay = Math.max(0, Math.round(now - timestamp));
    setLatency(delay);

    const elapsed = now - lastFrameTimeRef.current;
    if (elapsed >= 1000) {
      setFps(frameCountRef.current);
      frameCountRef.current = 0;
      lastFrameTimeRef.current = now;
    }
  };

  // ===== 手勢追蹤 =====
  // 分辨 tap / long-press / swipe / drag，並轉成 canvas 座標送到 backend
  const gestureRef = useRef(null);
  const LONG_PRESS_MS = 500;
  const MOVE_THRESHOLD_PX = 8;
  const DRAG_SAMPLE_INTERVAL_MS = 30;

  const canvasCoords = (e) => {
    const canvas = canvasRef.current;
    if (!canvas || canvas.width === 0 || canvas.height === 0) return null;
    const rect = canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return null;
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const src = e.touches?.[0] || e.changedTouches?.[0] || e;
    return {
      x: Math.max(0, Math.floor((src.clientX - rect.left) * scaleX)),
      y: Math.max(0, Math.floor((src.clientY - rect.top) * scaleY)),
    };
  };

  const sendGestureStroke = async (points, durationMs) => {
    const strokes = [
      { points, duration_ms: Math.max(1, Math.round(durationMs)), start_ms: 0 },
    ];

    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'gesture', strokes }));
        return;
      } catch (err) {
        console.warn('透過 WS 發送手勢失敗，改用 HTTP 後備:', err);
      }
    }

    try {
      await api.sendGesture(androidId, strokes);
    } catch (err) {
      console.error('發送手勢失敗:', err);
      const msg = err?.response?.data?.detail || err?.message || '發送手勢失敗';
      setErrorBanner(msg);
    }
  };

  const handlePointerStart = (e) => {
    e.preventDefault();
    const pt = canvasCoords(e);
    if (!pt) return;
    const { x, y } = pt;
    const now = performance.now();

    const longPressTimer = setTimeout(() => {
      const g = gestureRef.current;
      if (!g || g.fired) return;
      const dx = g.lastX - g.startX;
      const dy = g.lastY - g.startY;
      if (Math.hypot(dx, dy) < MOVE_THRESHOLD_PX) {
        g.isLongPress = true;
      }
    }, LONG_PRESS_MS);

    gestureRef.current = {
      startX: x,
      startY: y,
      lastX: x,
      lastY: y,
      startTs: now,
      points: [{ x, y, t: now }],
      longPressTimer,
      isLongPress: false,
      fired: false,
    };
  };

  const handlePointerMove = (e) => {
    const g = gestureRef.current;
    if (!g) return;
    const pt = canvasCoords(e);
    if (!pt) return;
    const { x, y } = pt;
    const now = performance.now();
    g.lastX = x;
    g.lastY = y;
    const last = g.points[g.points.length - 1];
    if (now - last.t >= DRAG_SAMPLE_INTERVAL_MS) {
      g.points.push({ x, y, t: now });
    }
  };

  const handlePointerEnd = async (e) => {
    const g = gestureRef.current;
    if (!g || g.fired) return;
    g.fired = true;
    clearTimeout(g.longPressTimer);
    gestureRef.current = null;

    const pt = canvasCoords(e) || { x: g.lastX, y: g.lastY };
    const { x, y } = pt;
    const endTs = performance.now();
    const totalDurationMs = endTs - g.startTs;
    const dx = x - g.startX;
    const dy = y - g.startY;
    const totalDistance = Math.hypot(dx, dy);

    const points = g.points.slice();
    const lastPt = points[points.length - 1];
    if (lastPt.x !== x || lastPt.y !== y) {
      points.push({ x, y, t: endTs });
    }

    if (totalDistance < MOVE_THRESHOLD_PX) {
      if (g.isLongPress || totalDurationMs >= LONG_PRESS_MS) {
        await sendGestureStroke(
          [{ x: g.startX, y: g.startY }],
          Math.max(LONG_PRESS_MS, totalDurationMs),
        );
      } else {
        await sendGestureStroke(
          [{ x: g.startX, y: g.startY }],
          Math.min(80, Math.max(30, totalDurationMs)),
        );
      }
    } else {
      const simplified = points.length <= 20
        ? points.map((p) => ({ x: p.x, y: p.y }))
        : simplifyPoints(points, 20);
      await sendGestureStroke(simplified, totalDurationMs);
    }
  };

  const handlePointerCancel = () => {
    const g = gestureRef.current;
    if (g) clearTimeout(g.longPressTimer);
    gestureRef.current = null;
  };

  const simplifyPoints = (pts, targetCount) => {
    if (pts.length <= targetCount) return pts.map((p) => ({ x: p.x, y: p.y }));
    const out = [];
    const step = (pts.length - 1) / (targetCount - 1);
    for (let i = 0; i < targetCount; i++) {
      const idx = Math.round(i * step);
      const p = pts[idx];
      out.push({ x: p.x, y: p.y });
    }
    return out;
  };

  const handleKeyPress = async (keycode) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'key', keycode }));
        return;
      } catch (_) {}
    }
    try {
      await api.sendKeyEvent(androidId, keycode);
    } catch (err) {
      console.error('發送按鍵事件失敗:', err);
      setErrorBanner('發送按鍵事件失敗');
    }
  };

  const handleTextSubmit = async () => {
    if (!textInputValue.trim()) return;
    const text = textInputValue;

    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'input_text', text }));
        setTextInputValue('');
        setShowTextInput(false);
        return;
      } catch (_) {}
    }

    try {
      await api.sendTextInput(androidId, text);
      setTextInputValue('');
      setShowTextInput(false);
    } catch (err) {
      setErrorBanner('發送文字失敗');
    }
  };

  const handleScreenshot = () => {
    const canvas = canvasRef.current;
    if (!canvas || !isCapturingRef.current || canvas.width === 0 || canvas.height === 0) {
      setErrorBanner('尚未收到畫面，請等待串流顯示後再截圖。');
      return;
    }
    try {
      const dataUrl = canvas.toDataURL('image/jpeg', 0.92);
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = `screenshot_${androidId}_${Date.now()}.jpg`;
      link.click();
    } catch (err) {
      console.error('截圖匯出失敗:', err);
      setErrorBanner('截圖匯出失敗');
    }
  };

  const toggleFullscreen = async () => {
    const container = document.getElementById('remote-screen-container');
    if (!container) return;
    try {
      if (!document.fullscreenElement) {
        await container.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch (err) {
      console.warn('切換全螢幕失敗:', err);
    }
  };

  const handleQualityChange = async (newQuality) => {
    setQuality(newQuality);
    qualityRef.current = newQuality;
    await startScreenCapture(newQuality, scaleRef.current);
  };

  const handleScaleChange = async (newScale) => {
    setScale(newScale);
    scaleRef.current = newScale;
    await startScreenCapture(qualityRef.current, newScale);
  };

  const handleReconnect = async () => {
    setErrorBanner('');
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) {
      connectWebSocket();
      return;
    }
    await stopScreenCapture();
    await startScreenCapture(qualityRef.current, scaleRef.current);
    try {
      ws.send(JSON.stringify({ type: 'request_frame' }));
    } catch (_) {}
  };

  const statusBadge = {
    connecting: { label: '連線中', cls: 'bg-amber-400/20 text-amber-100 border-amber-300/40' },
    streaming: { label: isCapturing ? '串流中' : '等待畫面', cls: 'bg-emerald-400/20 text-emerald-100 border-emerald-300/40' },
    disconnected: { label: '已斷線', cls: 'bg-red-400/20 text-red-100 border-red-300/40' },
  }[connStatus];

  return (
    <div
      id="remote-screen-container"
      className={`fixed inset-0 z-[75] !mt-0 bg-black/95 flex items-center justify-center ${
        isFullscreen ? 'p-0' : 'p-3 sm:p-4'
      }`}
    >
      <div
        className={`bg-gray-900 shadow-2xl w-full flex flex-col overflow-hidden ${
          isFullscreen ? 'h-full max-w-none rounded-none' : 'max-w-6xl h-[92vh] max-h-[92vh] rounded-xl'
        }`}
      >

        {/* 標題列 */}
        <div className="shrink-0 bg-gradient-to-r from-purple-600 to-indigo-600 px-6 py-4 flex justify-between items-center text-white rounded-t-xl">
          <div>
            <div className="flex items-center gap-2.5">
              <h3 className="text-xl font-bold flex items-center">
                📱 螢幕遠端控制
              </h3>
              <span className={`text-xs px-2 py-0.5 rounded-full border ${statusBadge.cls}`}>
                {statusBadge.label}
              </span>
            </div>
            <p className="text-purple-200 text-sm">
              {device.device_model} ({androidId})
            </p>
          </div>

          <div className="flex items-center gap-4">
            <div className="text-right text-sm">
              <div className="text-purple-200">
                FPS: <span className="font-mono font-bold text-white">{fps}</span>
              </div>
              <div className="text-purple-200">
                延遲: <span className="font-mono font-bold text-white">{latency}ms</span>
              </div>
            </div>

            <button
              onClick={handleScreenshot}
              className="p-2 hover:bg-white/20 rounded transition"
              title="截圖並下載"
            >
              <Camera size={20} />
            </button>

            <button
              onClick={toggleFullscreen}
              className="p-2 hover:bg-white/20 rounded transition"
              title={isFullscreen ? '退出全螢幕' : '全螢幕顯示'}
            >
              {isFullscreen ? <Minimize2 size={20} /> : <Maximize2 size={20} />}
            </button>

            <button
              onClick={onClose}
              className="p-2 hover:bg-white/20 rounded transition"
              title="關閉"
            >
              <X size={24} />
            </button>
          </div>
        </div>

        {/* 錯誤 / 狀態提示條 */}
        {(errorBanner || waitHint) && (
          <div className="shrink-0 bg-amber-950/90 border-b border-amber-700/60 px-6 py-2.5 flex items-center justify-between gap-3 text-amber-100 text-sm">
            <div className="flex items-center gap-2">
              <AlertTriangle size={16} className="text-amber-400 shrink-0" />
              <span>{errorBanner || waitHint}</span>
            </div>
            {errorBanner && (
              <button
                onClick={() => setErrorBanner('')}
                className="text-amber-300 hover:text-white text-xs underline shrink-0"
              >
                關閉提示
              </button>
            )}
          </div>
        )}

        {/* 畫面顯示區：始終掛載 canvas 確保首幀立即繪製，並限制高度避免 oversize */}
        <div
          className={`relative flex-1 min-h-0 bg-gray-950 flex justify-center ${
            fitMode === 'fit'
              ? 'overflow-hidden p-2 sm:p-3 items-center'
              : 'overflow-auto p-3 items-start'
          }`}
        >
          <canvas
            ref={canvasRef}
            onMouseDown={handlePointerStart}
            onMouseMove={handlePointerMove}
            onMouseUp={handlePointerEnd}
            onMouseLeave={handlePointerCancel}
            onTouchStart={handlePointerStart}
            onTouchMove={handlePointerMove}
            onTouchEnd={handlePointerEnd}
            onTouchCancel={handlePointerCancel}
            className={`border-2 border-purple-500 rounded shadow-2xl cursor-crosshair select-none touch-none ${
              fitMode === 'fit' ? 'max-w-full max-h-full w-auto h-auto object-contain' : ''
            } ${isCapturing ? 'block' : 'hidden'}`}
            style={{ imageRendering: 'crisp-edges' }}
          />
          {!isCapturing && (
            <div className="text-center text-gray-400">
              <RotateCcw className="w-16 h-16 mx-auto mb-4 animate-spin" />
              <p>正在啟動螢幕截取...</p>
              <p className="text-sm mt-2">請確認裝置螢幕已亮起並授予螢幕錄製權限</p>
            </div>
          )}
        </div>

        {/* 控制列 */}
        <div className="shrink-0 bg-gray-900 px-6 py-4 border-t border-gray-700 rounded-b-xl">
          <div className="flex flex-wrap items-center justify-between gap-4">

            {/* 虛擬按鍵 */}
            <div className="flex gap-2 flex-wrap">
              <button
                onClick={() => handleKeyPress(3)}
                className="bg-gray-700 hover:bg-gray-600 text-white px-4 py-2 rounded text-sm transition"
                title="HOME 鍵"
              >
                🏠 Home
              </button>
              <button
                onClick={() => handleKeyPress(4)}
                className="bg-gray-700 hover:bg-gray-600 text-white px-4 py-2 rounded text-sm transition"
                title="BACK 鍵"
              >
                ◀️ Back
              </button>
              <button
                onClick={() => handleKeyPress(187)}
                className="bg-gray-700 hover:bg-gray-600 text-white px-4 py-2 rounded text-sm transition"
                title="最近使用的應用程式"
              >
                📋 Recent
              </button>
              <button
                onClick={() => setShowTextInput(!showTextInput)}
                className="bg-blue-600 hover:bg-blue-700 text-white px-4 py-2 rounded text-sm transition flex items-center gap-1"
                title="輸入文字"
              >
                <Type size={16} /> 輸入文字
              </button>
            </div>

            {/* 品質與縮放設定 */}
            <div className="flex items-center gap-4 text-sm text-gray-300">
              <label className="flex items-center gap-2">
                品質:
                <select
                  value={quality}
                  onChange={(e) => handleQualityChange(Number(e.target.value))}
                  className="bg-gray-700 border-gray-600 rounded px-2 py-1 text-white"
                >
                  <option value={30}>低 (30%)</option>
                  <option value={50}>中 (50%)</option>
                  <option value={70}>高 (70%)</option>
                  <option value={90}>極高 (90%)</option>
                </select>
              </label>

              <label className="flex items-center gap-2">
                解析度:
                <select
                  value={scale}
                  onChange={(e) => handleScaleChange(Number(e.target.value))}
                  className="bg-gray-700 border-gray-600 rounded px-2 py-1 text-white"
                >
                  <option value={1}>100%</option>
                  <option value={2}>50%</option>
                  <option value={3}>33%</option>
                  <option value={4}>25%</option>
                </select>
              </label>

              <button
                type="button"
                onClick={() => setFitMode((prev) => (prev === 'fit' ? 'actual' : 'fit'))}
                className="bg-gray-700 hover:bg-gray-600 border border-gray-600 rounded px-2.5 py-1 text-white text-xs transition"
                title="切換視窗縮放與 1:1 原始像素"
              >
                {fitMode === 'fit' ? '適應視窗' : '1:1 原寸'}
              </button>
            </div>

            {/* 重新連線按鈕 */}
            <button
              onClick={handleReconnect}
              className="bg-purple-600 hover:bg-purple-700 text-white px-4 py-2 rounded text-sm transition flex items-center gap-2"
            >
              <RotateCcw size={16} /> 重新連線
            </button>
          </div>

          {/* 文字輸入框（條件顯示） */}
          {showTextInput && (
            <div className="mt-4 flex gap-2">
              <input
                type="text"
                value={textInputValue}
                onChange={(e) => setTextInputValue(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') handleTextSubmit();
                }}
                placeholder="輸入文字後按 Enter..."
                className="flex-1 bg-gray-700 border border-gray-600 rounded px-3 py-2 text-white text-sm focus:outline-none focus:border-purple-500"
                autoFocus
              />
              <button
                onClick={handleTextSubmit}
                className="bg-green-600 hover:bg-green-700 text-white px-4 py-2 rounded text-sm transition"
              >
                送出
              </button>
              <button
                onClick={() => {
                  setShowTextInput(false);
                  setTextInputValue('');
                }}
                className="bg-red-600 hover:bg-red-700 text-white px-4 py-2 rounded text-sm transition"
              >
                取消
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export default RemoteScreen;
