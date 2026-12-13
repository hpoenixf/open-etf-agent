// Generated from login.mts. Change the TypeScript and run node scripts/browser-assets.mjs --write.
function requireElement(id, elementType) {
    const element = document.getElementById(id);
    if (!(element instanceof elementType))
        throw Error('登录页结构不完整。');
    return element;
}
const form = requireElement('login', HTMLFormElement), scope = requireElement('session', HTMLElement), status = requireElement('status', HTMLElement), email = requireElement('email', HTMLInputElement), password = requireElement('password', HTMLInputElement), logout = requireElement('logout', HTMLButtonElement);
const login = form.querySelector('button');
if (!login)
    throw Error('登录页结构不完整。');
const message = (error) => error instanceof Error ? error.message : '操作未完成，请重试。';
async function refresh() {
    const response = await fetch('/api/account/status');
    if (!response.ok)
        throw Error('无法确认会话状态。');
    const value = await response.json();
    if (!value ||
        typeof value !== 'object' ||
        !('authenticated' in value) ||
        typeof value.authenticated !== 'boolean')
        throw Error('无法确认会话状态。');
    form.hidden = value.authenticated;
    scope.hidden = !value.authenticated;
}
async function submit(path, body) {
    const response = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body)
    });
    if (!response.ok)
        throw Error(response.status === 429 ? '请求过于频繁，请稍后再试。' : '操作未完成，请重试。');
}
form.addEventListener('submit', async (event) => {
    event.preventDefault();
    login.disabled = true;
    status.textContent = '';
    try {
        await submit('/api/auth/sign-in/email', { email: email.value, password: password.value });
        await refresh();
    }
    catch (error) {
        status.textContent = message(error);
    }
    finally {
        password.value = '';
        login.disabled = false;
    }
});
logout.addEventListener('click', async () => {
    logout.disabled = true;
    status.textContent = '';
    try {
        await submit('/api/auth/sign-out', {});
        await refresh();
    }
    catch (error) {
        status.textContent = message(error);
    }
    finally {
        logout.disabled = false;
    }
});
refresh().catch((error) => {
    status.textContent = message(error);
});
export {};
