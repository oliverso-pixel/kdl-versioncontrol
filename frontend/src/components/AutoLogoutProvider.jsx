import React, { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import api from '../services/api';
import AuthUser from '../models/AuthUser';

const AutoLogoutProvider = ({ children }) => {
    const location = useLocation();
    const timeoutRef = useRef(null);
    const [sessionPolicy, setSessionPolicy] = useState(() => {
        const uid = localStorage.getItem('userId');
        const storedExempt = localStorage.getItem('sessionTimeoutExempt') === 'true' || String(uid) === '1';
        const storedMins = parseInt(localStorage.getItem('sessionTimeoutMinutes') || '60', 10);
        return {
            exempt: storedExempt,
            minutes: Number.isFinite(storedMins) && storedMins > 0 ? storedMins : 60,
        };
    });

    const handleAutoLogout = (minutes) => {
        AuthUser.logoutAndClear();
        alert(`您已經超過 ${minutes} 分鐘沒有操作，將自動登出。`);
        window.location.href = '/login?reason=timeout';
    };

    useEffect(() => {
        const token = localStorage.getItem('token');
        if (!token) return;

        let cancelled = false;
        const loadPolicy = () => {
            const uid = localStorage.getItem('userId');
            if (String(uid) === '1') {
                if (!cancelled) {
                    localStorage.setItem('sessionTimeoutExempt', 'true');
                    setSessionPolicy({ exempt: true, minutes: 60 });
                }
                return;
            }
            api.getSessionConfig()
                .then((res) => {
                    if (cancelled || !res) return;
                    const exempt = Boolean(res.session_timeout_exempt || String(res.user_id) === '1');
                    const mins = Number(res.session_timeout_minutes) > 0 ? Number(res.session_timeout_minutes) : 60;
                    localStorage.setItem('sessionTimeoutExempt', exempt ? 'true' : 'false');
                    if (!exempt) {
                        localStorage.setItem('sessionTimeoutMinutes', String(mins));
                    }
                    setSessionPolicy({ exempt, minutes: mins });
                })
                .catch(() => {
                    // 保留 localStorage 備援設定
                });
        };

        loadPolicy();
        const onUpdated = () => loadPolicy();
        window.addEventListener('system-settings-updated', onUpdated);
        return () => {
            cancelled = true;
            window.removeEventListener('system-settings-updated', onUpdated);
        };
    }, [location.pathname]);

    useEffect(() => {
        const isLoggedIn = Boolean(localStorage.getItem('token') && localStorage.getItem('apiMode'));
        const uid = localStorage.getItem('userId');
        const isExempt = sessionPolicy.exempt || String(uid) === '1';

        if (!isLoggedIn || isExempt) {
            if (timeoutRef.current) clearTimeout(timeoutRef.current);
            return;
        }

        const timeoutMs = Math.max(5, sessionPolicy.minutes || 60) * 60 * 1000;
        const resetTimer = () => {
            if (timeoutRef.current) clearTimeout(timeoutRef.current);
            timeoutRef.current = setTimeout(() => handleAutoLogout(sessionPolicy.minutes), timeoutMs);
        };

        resetTimer();
        const events = ['mousemove', 'mousedown', 'click', 'scroll', 'keypress', 'touchstart'];
        events.forEach((event) => window.addEventListener(event, resetTimer));

        return () => {
            if (timeoutRef.current) clearTimeout(timeoutRef.current);
            events.forEach((event) => window.removeEventListener(event, resetTimer));
        };
    }, [location.pathname, sessionPolicy.exempt, sessionPolicy.minutes]);

    return <>{children}</>;
};

export default AutoLogoutProvider;
