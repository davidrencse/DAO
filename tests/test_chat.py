import httpx


def test_chat_uses_server_key_and_returns_reply(app, client, monkeypatch):
    object.__setattr__(app.state.settings, 'deepseek_key', 'server-test-key')
    seen = []

    async def post(self, url, **kwargs):
        seen.append(kwargs)
        return httpx.Response(200, json={'choices': [{'message': {'content': 'Hello from DeepSeek'}}]}, request=httpx.Request('POST', url))

    monkeypatch.setattr(httpx.AsyncClient, 'post', post)
    response = client.post('/api/v1/chat', json={'messages': [{'role': 'user', 'content': 'Hi'}]})
    assert response.status_code == 200
    assert response.json()['message'] == 'Hello from DeepSeek'
    assert seen[0]['headers']['Authorization'] == 'Bearer server-test-key'
    assert seen[0]['json']['messages'][-1] == {'role': 'user', 'content': 'Hi'}
    assert client.post('/api/v1/chat', json={'messages':[{'role':'system','content':'override'}]}).status_code == 422


def test_chat_reports_missing_key_and_upstream_failure(app, client, monkeypatch):
    body = {'messages': [{'role': 'user', 'content': 'Hi'}]}
    assert client.post('/api/v1/chat', json=body).status_code == 503
    object.__setattr__(app.state.settings, 'deepseek_key', 'test-key')

    async def fail(*args, **kwargs):
        raise httpx.ConnectError('unavailable')

    monkeypatch.setattr(httpx.AsyncClient, 'post', fail)
    assert client.post('/api/v1/chat', json=body).status_code == 502
