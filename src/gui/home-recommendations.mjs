// Generated from home-recommendations.mts. Change the TypeScript and run node scripts/browser-assets.mjs --write.
export async function homeActionId(projectId, ref, conversationId) {
    const parts = conversationId
        ? ['home-chat@1', projectId, ref.batchId, ref.id, conversationId]
        : ['home-watch@1', projectId, ref.batchId, ref.id];
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(parts)));
    return ((conversationId ? 'm' : 'w') +
        Array.from(new Uint8Array(digest).slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join(''));
}
// Render only after a positive capability check. A page change never calls the
// server. No recommendation content is persisted in browser storage.
export function mountHomeRecommendations(intro, api, start) {
    const doc = intro.ownerDocument;
    const root = doc.createElement('section');
    root.id = 'home-recommendations';
    root.setAttribute('aria-label', '今日推荐');
    intro.append(root);
    const pageSize = 3;
    let data, page = 0, revision = 0, blocked = false, failed = false;
    const accepted = new Set();
    const endpoint = '/api/home-recommendations';
    const cardKey = (r) => r.batchId + ':' + r.id;
    function button(label, act) {
        const b = doc.createElement('button');
        b.type = 'button';
        b.textContent = label;
        b.className = 'secondary';
        b.addEventListener('click', act);
        return b;
    }
    function paint() {
        root.replaceChildren();
        if (failed) {
            root.append(button('暂时读不到推荐，重试', () => void read()));
            return;
        }
        if (!data)
            return;
        const { batchId, batches } = data;
        const cards = data.items.filter((card) => !accepted.has(batchId + ':' + card.id));
        const pages = Math.ceil(cards.length / pageSize);
        page = Math.min(page, Math.max(0, pages - 1));
        const header = doc.createElement('header');
        const title = doc.createElement('small');
        title.setAttribute('role', 'status');
        const current = batches[0]?.batchId === batchId;
        title.textContent =
            (current ? '今日推荐' : '上一轮推荐') +
                (pages ? ' · ' + (page + 1) + '/' + pages : ' · 暂无新话题');
        header.append(title);
        const other = batches.find((b) => b.batchId !== batchId);
        if (other)
            header.append(button(current ? '上一轮' : '回到最新', () => void read(other.batchId)));
        if (pages > 1) {
            const next = button('换一组', () => {
                page = (page + 1) % pages;
                paint();
                root.querySelector('#home-feed-next')?.focus();
            });
            next.id = 'home-feed-next';
            header.append(next);
        }
        root.append(header);
        if (!batchId)
            return;
        for (const card of cards.slice(page * pageSize, (page + 1) * pageSize)) {
            const item = button('', () => {
                if (!blocked && item.isConnected)
                    start(card, { batchId, id: card.id });
            });
            item.className = 'home-feed-card';
            item.disabled = blocked;
            const label = doc.createElement('strong'), purpose = doc.createElement('small'), prompt = doc.createElement('span');
            label.textContent = card.title;
            purpose.textContent = card.action === 'chat' ? '发起对话' : '设置定时任务';
            // Show the exact prompt before a click can send it, not a model-written
            // description that might disguise a different action.
            prompt.textContent = card.prompt;
            item.append(label, purpose, prompt);
            root.append(item);
        }
    }
    async function read(id) {
        const ticket = ++revision;
        failed = false;
        root.setAttribute('aria-busy', 'true');
        try {
            const result = await api(endpoint + (id ? '?batchId=' + encodeURIComponent(id) : ''), undefined, 8000);
            if (ticket !== revision)
                return;
            if (!Array.isArray(result?.items) ||
                result.items.length > 15 ||
                !Array.isArray(result.batches) ||
                (id && result.batchId !== id))
                throw Error('INVALID_FEED');
            data = result;
            page = 0;
        }
        catch {
            if (ticket !== revision)
                return;
            failed = true;
        }
        root.removeAttribute('aria-busy');
        paint();
    }
    void read();
    return {
        setBlocked(value) {
            if (blocked === value)
                return;
            blocked = value;
            for (const b of root.querySelectorAll('.home-feed-card'))
                b.disabled = blocked;
        },
        dispose() {
            revision++;
            root.remove();
        },
        async accepted(ref, receipt) {
            const key = cardKey(ref);
            if (accepted.has(key))
                return;
            accepted.add(key);
            paint();
            try {
                await api(endpoint + '/consume', { batchId: ref.batchId, id: ref.id, receipt }, 8000);
            }
            catch (error) {
                // A lost acknowledgement must not retry an accepted chat or Watch.
                if (error instanceof Error && error.message === 'HOME_ACTION_UNCONFIRMED') {
                    accepted.delete(key);
                    paint();
                }
            }
        }
    };
}
