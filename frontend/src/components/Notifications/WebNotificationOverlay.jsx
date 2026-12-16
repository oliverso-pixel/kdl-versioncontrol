import React, { createContext, useContext, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Bell, AlertTriangle, Megaphone, CheckCircle2, X, Clock } from 'lucide-react';
import api from '../../services/api';

const WebNotificationContext = createContext({
  items: [],
  unreadCount: 0,
  acknowledge: async () => {},
  refresh: async () => {},
  openDetail: () => {},
});

const formatTime = (isoStr) => {
  if (!isoStr) return '—';
  const d = new Date(isoStr);
  if (isNaN(d.getTime())) return isoStr;
  return d.toLocaleString('zh-HK', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const playAlertTone = () => {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, ctx.currentTime);
    gain.gain.setValueAtTime(0.05, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.35);
  } catch {
    // 瀏覽器未允許自動播放音效時忽略
  }
};

export function WebNotificationProvider({ children }) {
  const [items, setItems] = useState([]);
  const [selectedDetail, setSelectedDetail] = useState(null);
  const [ackingId, setAckingId] = useState(null);
  const seenUrgentIdsRef = useRef(new Set());

  const refresh = useCallback(async () => {
    try {
      const res = await api.getActiveWebNotifications();
      const next = Array.isArray(res?.items) ? res.items : [];
      setItems(next);

      const hasNewUrgent = next.some(
        (it) => it.priority === 'urgent' && !it.acknowledged && !seenUrgentIdsRef.current.has(it.id)
      );
      next.forEach((it) => {
        if (it.priority === 'urgent') seenUrgentIdsRef.current.add(it.id);
      });
      if (hasNewUrgent) {
        playAlertTone();
      }
    } catch {
      // 未登入或權杖過期時交由 api.js 處理
    }
  }, []);

  useEffect(() => {
    refresh();
    const timer = setInterval(refresh, 15000);
    const handler = () => refresh();
    window.addEventListener('mdm-notifications-updated', handler);
    return () => {
      clearInterval(timer);
      window.removeEventListener('mdm-notifications-updated', handler);
    };
  }, [refresh]);

  const acknowledge = useCallback(async (notificationId) => {
    setAckingId(notificationId);
    try {
      await api.ackWebNotification(notificationId);
      setItems((prev) =>
        prev.map((it) =>
          it.id === notificationId
            ? { ...it, acknowledged: true, acknowledged_at: new Date().toISOString() }
            : it
        )
      );
      setSelectedDetail((prev) =>
        prev && prev.id === notificationId ? { ...prev, acknowledged: true } : prev
      );
    } catch (err) {
      alert('確認通知失敗：' + (err.message || '伺服器錯誤'));
    } finally {
      setAckingId(null);
    }
  }, []);

  const unreadCount = useMemo(
    () => items.filter((it) => !it.acknowledged).length,
    [items]
  );

  const activeUrgent = useMemo(
    () => items.find((it) => it.priority === 'urgent' && !it.acknowledged) || null,
    [items]
  );

  const value = useMemo(
    () => ({
      items,
      unreadCount,
      acknowledge,
      refresh,
      openDetail: (it) => setSelectedDetail(it),
    }),
    [items, unreadCount, acknowledge, refresh]
  );

  return (
    <WebNotificationContext.Provider value={value}>
      {children}

      {/* 緊急廣播遮罩 Modal（須點擊確認才關閉） */}
      {activeUrgent && (
        <div className="fixed inset-0 z-[90] bg-rose-950/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl max-w-lg w-full shadow-2xl border-2 border-rose-500 overflow-hidden animate-in fade-in">
            <div className="bg-gradient-to-r from-rose-700 via-red-600 to-rose-600 px-6 py-4 text-white flex items-center gap-3">
              <div className="w-10 h-10 rounded-2xl bg-white/20 flex items-center justify-center shrink-0">
                <AlertTriangle className="w-6 h-6 text-white" />
              </div>
              <div className="min-w-0">
                <span className="inline-block text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded-full bg-white/20 text-white mb-0.5">
                  URGENT · 緊急廣播
                </span>
                <h3 className="text-lg font-bold leading-snug break-words">{activeUrgent.title}</h3>
              </div>
            </div>

            <div className="p-6 space-y-4">
              <div className="rounded-2xl bg-rose-50/70 border border-rose-200 p-4 text-sm text-slate-900 whitespace-pre-wrap break-words leading-relaxed">
                {activeUrgent.body}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                <span>發送者：{activeUrgent.sender_display_name || activeUrgent.sender_username || '系統管理員'}</span>
                <span className="inline-flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5" />
                  有效至 {formatTime(activeUrgent.effective_end_at)}
                </span>
              </div>

              <button
                type="button"
                disabled={ackingId === activeUrgent.id}
                onClick={() => acknowledge(activeUrgent.id)}
                className="w-full py-3 px-4 rounded-2xl bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-md transition"
              >
                <CheckCircle2 className="w-4 h-4" />
                {ackingId === activeUrgent.id ? '送出確認中...' : '我已閱知並確認'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 點擊跑馬燈或鈴鐺項目的詳情檢視 Modal */}
      {selectedDetail && (
        <div className="fixed inset-0 z-[80] bg-slate-950/50 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl max-w-md w-full shadow-2xl border border-slate-200 overflow-hidden">
            <div className="px-5 py-4 bg-slate-900 text-white flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <Megaphone className="w-4 h-4 text-amber-300 shrink-0" />
                <h3 className="text-sm font-bold truncate">{selectedDetail.title}</h3>
              </div>
              <button
                type="button"
                onClick={() => setSelectedDetail(null)}
                className="w-7 h-7 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-4">
              <div className="text-xs text-slate-500 flex flex-wrap items-center justify-between gap-2">
                <span>對象：{selectedDetail.target_label || '全體'}</span>
                <span>發送者：{selectedDetail.sender_display_name || selectedDetail.sender_username || '系統管理員'}</span>
              </div>
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 text-sm text-slate-800 whitespace-pre-wrap break-words">
                {selectedDetail.body}
              </div>
              <div className="text-[11px] text-slate-500 flex items-center justify-between">
                <span>開始：{formatTime(selectedDetail.effective_start_at)}</span>
                <span>結束：{formatTime(selectedDetail.effective_end_at)}</span>
              </div>
              <div className="flex justify-end gap-2">
                {!selectedDetail.acknowledged && (
                  <button
                    type="button"
                    disabled={ackingId === selectedDetail.id}
                    onClick={() => acknowledge(selectedDetail.id)}
                    className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold"
                  >
                    標記已讀確認
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedDetail(null)}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  關閉
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </WebNotificationContext.Provider>
  );
}

export function WebNotificationBell() {
  const { items, unreadCount, openDetail, acknowledge } = useContext(WebNotificationContext);
  const [open, setOpen] = useState(false);
  const wrapperRef = useRef(null);

  useEffect(() => {
    const onDocClick = (e) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  return (
    <div className="relative" ref={wrapperRef}>
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="relative p-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600 hover:text-indigo-600 transition"
        title="系統通知"
      >
        <Bell className="w-4 h-4" />
        {unreadCount > 0 && (
          <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-rose-600 text-white text-[10px] font-bold flex items-center justify-center shadow">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>

      {open && (
        <div className="absolute right-0 mt-2 w-80 sm:w-96 bg-white rounded-2xl shadow-xl border border-slate-200 z-40 overflow-hidden">
          <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
            <span className="text-xs font-bold text-slate-800">生效中的通知 ({items.length})</span>
            <span className="text-[11px] text-slate-500">未讀 {unreadCount} 則</span>
          </div>
          <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
            {items.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">目前沒有生效中的通知</div>
            ) : (
              items.map((it) => (
                <div
                  key={it.id}
                  onClick={() => {
                    setOpen(false);
                    openDetail(it);
                  }}
                  className={`px-4 py-3 cursor-pointer hover:bg-slate-50 transition ${
                    !it.acknowledged ? 'bg-indigo-50/40' : ''
                  }`}
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full border ${
                      it.priority === 'urgent'
                        ? 'bg-rose-50 text-rose-700 border-rose-200'
                        : it.priority === 'high'
                        ? 'bg-amber-50 text-amber-700 border-amber-200'
                        : 'bg-slate-100 text-slate-700 border-slate-200'
                    }`}>
                      {it.priority === 'urgent' ? '緊急廣播' : it.priority === 'high' ? '重要公告' : '一般通知'}
                    </span>
                    {!it.acknowledged ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          acknowledge(it.id);
                        }}
                        className="text-[11px] font-semibold text-indigo-600 hover:text-indigo-800"
                      >
                        標記已讀
                      </button>
                    ) : (
                      <span className="text-[10px] text-emerald-600 font-medium">已閱</span>
                    )}
                  </div>
                  <div className="text-xs font-bold text-slate-900 truncate">{it.title}</div>
                  <div className="text-xs text-slate-600 line-clamp-2 mt-0.5">{it.body}</div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function WebNotificationMarqueeBar() {
  const { items, openDetail } = useContext(WebNotificationContext);
  const importantItems = useMemo(
    () => items.filter((it) => it.priority === 'high'),
    [items]
  );

  if (importantItems.length === 0) return null;

  return (
    <div className="bg-gradient-to-r from-amber-50 via-amber-100/80 to-amber-50 border-b border-amber-200/90 px-4 py-2 flex items-center gap-3 shrink-0">
      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-600 text-white text-[11px] font-bold shrink-0 shadow-sm">
        <Megaphone className="w-3 h-3" />
        重要公告
      </span>
      <div className="mdm-marquee-container flex-1">
        <div className="mdm-marquee-track text-xs font-semibold text-amber-950">
          {importantItems.map((it) => (
            <button
              key={it.id}
              type="button"
              onClick={() => openDetail(it)}
              className="inline-flex items-center gap-2 hover:underline text-left cursor-pointer"
              title="點擊檢視完整公告"
            >
              <span className="font-bold text-amber-900">【{it.title}】</span>
              <span className="text-amber-800">{it.body.replace(/\s+/g, ' ')}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
