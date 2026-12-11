from typing import Literal

import httpx
from fastapi import HTTPException
from pydantic import Field

from .schemas import Strict


class Message(Strict):
    role: Literal['user', 'assistant']
    content: str = Field(min_length=1, max_length=6000)


class ChatRequest(Strict):
    messages: list[Message] = Field(min_length=1, max_length=20)


async def reply(body, settings):
    if not settings.deepseek_key:
        raise HTTPException(503, 'Chat is unavailable. Configure the server DeepSeek key.')
    if body.messages[-1].role != 'user':
        raise HTTPException(422, 'The last message must be from you.')
    try:
        async with httpx.AsyncClient(timeout=45) as client:
            result = await client.post('https://api.deepseek.com/chat/completions', headers={'Authorization': 'Bearer ' + settings.deepseek_key}, json={
                'model': settings.deepseek_model, 'max_tokens': 1200, 'thinking': {'type': 'disabled'},
                'messages': [{'role': 'system', 'content': 'You are Adapt, a concise and helpful campus planning assistant in DAO. You can discuss plans and answer questions. You have no tools and cannot view or change the schedule, files, accounts, or Todoist. Never claim to have performed an action. Ask for details when needed.'}, *[m.model_dump() for m in body.messages]],
            })
            result.raise_for_status()
            content = result.json()['choices'][0]['message']['content']
            if not isinstance(content, str) or not content.strip():
                raise ValueError('Empty response')
            return {'message': content, 'provider': 'deepseek'}
    except (httpx.HTTPError, ValueError, KeyError, TypeError, IndexError):
        raise HTTPException(502, 'DeepSeek could not respond. Try again.') from None
