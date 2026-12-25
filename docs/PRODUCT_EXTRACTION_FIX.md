# Why Products Are Not Being Extracted

## Root Cause

The `extractedData` field is **empty or missing** because:

1. **Spider Worker** only populates `extractedData` when you use **actions with `saveTo` parameter**
2. Without `saveTo`, the scraped data is only stored in `html` field
3. The product extractor **only checks `extractedData`**, not `html`

## Current Flow (What's Happening)

```
Spider Worker
  ↓ Scrapes page
  ↓ Gets HTML
  ↓ NO actions with "saveTo"
  ↓
Returns: {
  jobId: "11",
  url: "...",
  html: "<full HTML>",        ← Product data is HERE
  extractedData: {}           ← But this is EMPTY!
}
  ↓
Storage Service
  ↓ Checks extractedData
  ↓ It's empty!
  ↓
Logs: "Job 11 has no extractedData, skipping product extraction"
```

## Solution Options

### Option 1: Add Extract Action to Spider Worker ✅ RECOMMENDED

Modify your scraping job to include an **extract action**:

```json
{
  "url": "https://www.falabella.com.pe/falabella-pe/category/cat760706/Celulares-y-Telefonos",
  "actions": [
    {
      "type": "navigate",
      "url": "https://www.falabella.com.pe/falabella-pe/category/cat760706/Celulares-y-Telefonos",
      "waitUntil": "networkidle",
      "timeout": 30000
    },
    {
      "type": "waitForTimeout",
      "timeout": 3000
    },
    {
      "type": "evaluate",
      "expression": "document.getElementById('__NEXT_DATA__')?.textContent",
      "saveTo": "nextData"
    }
  ]
}
```

This will populate `extractedData.nextData` with the Falabella product JSON.

### Option 2: Parse HTML in Storage Service

Modify the storage service to extract from HTML if extractedData is missing:

```typescript
private async extractAndSaveProducts(result: FetchResult): Promise<void> {
  let dataToExtract = result.extractedData;
  
  // If no extractedData, try to parse HTML for __NEXT_DATA__
  if (!dataToExtract && result.html) {
    const match = result.html.match(/<script id="__NEXT_DATA__"[^>]*>(.*?)<\/script>/s);
    if (match?.[1]) {
      try {
        dataToExtract = { nextData: JSON.parse(match[1]) };
      } catch (e) {
        console.log('Failed to parse __NEXT_DATA__ from HTML');
      }
    }
  }
  
  if (!dataToExtract) {
    console.log('No extractedData available');
    return;
  }
  
  // Continue with extraction...
}
```

### Option 3: Add Extract Step to Action Executor

Add automatic extraction for known patterns:

```typescript
// In action-executor.service.ts, after navigate action
if (action.type === 'navigate' && action.url.includes('falabella.com')) {
  // Auto-extract __NEXT_DATA__
  const nextData = await page.evaluate(() => {
    const script = document.getElementById('__NEXT_DATA__');
    return script ? JSON.parse(script.textContent) : null;
  });
  
  if (nextData) {
    this.extractedData.nextData = nextData;
  }
}
```

## Testing the Fix

### Quick Test with Option 1

Create a test job with extract action:

```bash
curl -X POST http://localhost:3000/api/jobs \
  -H "Content-Type: application/json" \
  -d '{
    "url": "https://www.falabella.com.pe/falabella-pe/category/cat760706/Celulares-y-Telefonos",
    "actions": [
      {
        "type": "navigate",
        "url": "https://www.falabella.com.pe/falabella-pe/category/cat760706/Celulares-y-Telefonos",
        "waitUntil": "networkidle",
        "timeout": 30000
      },
      {
        "type": "evaluate",
        "expression": "document.getElementById('\''__NEXT_DATA__'\'')?.textContent",
        "saveTo": "productData"
      }
    ]
  }'
```

### Expected Result

```
Job 12 completed, storing its records...
[DEBUG] extractedData exists: true
[DEBUG] extractedData keys: [ 'productData' ]
✅ Extracted 48 products using Falabella strategy
✅ Product upsert complete: 48 new, 0 updated, 0 errors
```

## Which Option to Choose?

| Option | Pros | Cons | Recommendation |
|--------|------|------|----------------|
| 1. Add extract action | ✅ Explicit, flexible | Requires changing job config | ⭐ **Best** - Clean separation |
| 2. Parse HTML in storage | ✅ No worker changes | ❌ Tight coupling, slower | Use if can't modify worker |
| 3. Auto-extract in worker | ✅ Automatic | ❌ Hard-coded for Falabella | Good for dedicated scrapers |

## Recommended Implementation

I'll implement **Option 2 as fallback** so it works with existing jobs, but you should add extract actions for better performance.
