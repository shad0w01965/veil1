import { request } from './api-core.js';

export const authAPI = {
    async getSession(options) {
        return request('/api/session', options);
    },

    async login(username, password) {
        return request('/api/login', {
            method: 'POST',
            timeoutMs: 15000,
            body: JSON.stringify({ username, password }),
        });
    },

    async logout() {
        return request('/api/logout', { method: 'POST' });
    },
};

export const domainAPI = {
    async getDomains() {
        return request('/api/domains');
    },
};

export const quotaAPI = {
    async get() {
        return request('/api/user/quota');
    },
};
