# Config Tool - Full Documentation

## Overview
Manage server credential state and configuration lifecycle. Does **not** require a Notion client or token.

## Actions

### status
```json
{"action": "status"}
```
Returns `{ state, has_token, setup_url, token_source }` (`environment`, `oauth`, `relay`, or `null`).

### setup_start
```json
{"action": "setup_start"}
```
Returns setup instructions. In HTTP mode (`PUBLIC_URL` set) returns `<PUBLIC_URL>/authorize`; in stdio mode instructs setting `NOTION_TOKEN`.

### setup_reset
```json
{"action": "setup_reset"}
```
Clears in-memory credential state and deletes the saved encrypted config file.

### setup_complete
```json
{"action": "setup_complete"}
```
Re-runs credential resolution (`NOTION_TOKEN` env var or saved config file) and returns updated status.

### set
```json
{"action": "set", "key": "NOTION_TOKEN", "value": "..."}
```
Not supported for runtime mutation. Returns `ok: false` directing you to use `setup_reset` then `setup_start`.

### cache_clear
```json
{"action": "cache_clear"}
```
No-op placeholder; returns `{ ok: true, cleared: 0 }` because Notion API responses are not cached at this layer.

## Parameters
- `action` - Required: `status` | `setup_start` | `setup_reset` | `setup_complete` | `set` | `cache_clear`
- `force` - Optional boolean (accepted by schema)
- `key` - Optional setting key (for `set`)
- `value` - Optional setting value (for `set`)
