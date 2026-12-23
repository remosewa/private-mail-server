# Migration Encryption Changes

## Overview
Fixed email migrations to properly encrypt folder and label names using public key encryption instead of storing them as plain text. This ensures that folder and label names are never exposed server-side, maintaining end-to-end encryption.

## Key Changes

### 1. Added `secretUUID` to Migration Records
- **File**: `lambda/migration/types.ts`, `lambda/migration/db-utils.ts`
- Each migration now generates a `secretUUID` (using `crypto.randomUUID()`)
- This UUID is used to create deterministic hashes for folder/label names
- **CRITICAL**: The `secretUUID` must never be logged anywhere
- When migration completes, the user clicks "Complete" to permanently delete the migration record (including the `secretUUID`)

### 2. Secure Hashing with SHA-256
- **File**: `lambda/migration/db-utils.ts`
- Added `hashFolderOrLabelName(name, secretUUID)` function
- Uses SHA-256 to hash `${secretUUID}:${name}` 
- Returns base64url-encoded hash (12 characters) safe for use as ID
- Deterministic: same name + secretUUID always produces same hash
- Irreversible: cannot recover original name from hash alone

### 3. Individual Folder/Label Records
- **Changed from**: Single encrypted blob containing all folders/labels
- **Changed to**: Individual DynamoDB records per folder/label
- Each record contains:
  - `folderId` or `labelId`: Hashed ID (from SHA-256)
  - `encryptedName`: RSA-encrypted name using user's public key
  - `lastUpdatedAt`: ISO-8601 timestamp for sync
  - `version`: For optimistic locking
  - `color`: (labels only) Label color

### 4. Folder Ordering Record
- **File**: `lambda/migration/db-utils.ts`
- New record: `PK: USER#<userId>, SK: FOLDER_ORDER#`
- Contains array of folder IDs in display order
- No encryption needed (just IDs, which are already hashed)
- Includes `lastUpdatedAt` and `version` fields

### 5. Updated Mbox Worker
- **File**: `lambda/mbox-worker/handler.ts`
- Now retrieves `secretUUID` from migration state
- Gets user's public key from USERS_TABLE
- For each folder/label encountered:
  1. Hash the name with `secretUUID` to get deterministic ID
  2. Encrypt the name with user's public key
  3. Create/update folder or label record in DynamoDB
- Tracks seen folders/labels per batch to avoid redundant writes
- Reserved folders (INBOX, SENT, etc.) use their IDs directly without hashing

### 6. Encryption Functions
- **File**: `lambda/migration/db-utils.ts`
- `getUserPublicKey(userId)`: Fetches user's public key from USERS_TABLE
- `encryptName(plaintext, publicKeyPem)`: RSA-OAEP encryption for folder/label names
- `createOrUpdateFolder(userId, folderId, encryptedName)`: Creates folder record
- `createOrUpdateLabel(userId, labelId, encryptedName, color)`: Creates label record
- `updateFolderOrdering(userId, folderIds)`: Updates folder order

### 7. Complete Migration Endpoint
- **File**: `lambda/api-handler/routes/migration.ts`
- New endpoint: `POST /migration/complete`
- Deletes the migration record (including `secretUUID`)
- Only works when migration state is 'completed'
- Makes the hash irreversible by destroying the secret

### 8. UI Changes
- **File**: `web-client/src/components/settings/MboxMigration.tsx`
- Added "Complete Migration" button shown after successful migration
- Button calls `/migration/complete` endpoint
- Explains that clicking will permanently delete the migration record

## Security Benefits

1. **End-to-End Encryption**: Folder and label names are encrypted with user's public key, server never sees plain text
2. **Deterministic Hashing**: Same folder name always gets same ID during migration (enables deduplication)
3. **Irreversible**: After clicking "Complete", the `secretUUID` is deleted, making it impossible to reverse hashes
4. **No Logging**: `secretUUID` is never logged, preventing accidental exposure

## Migration Flow

1. User uploads mbox archive
2. System generates `secretUUID` and stores in migration record
3. Worker processes messages:
   - Encounters folder "Work Projects"
   - Hashes: `SHA256(secretUUID + "Work Projects")` → `abc123xyz789`
   - Encrypts: `RSA(publicKey, "Work Projects")` → encrypted blob
   - Stores: `FOLDER#abc123xyz789` with encrypted name
   - Assigns emails to folder using ID `abc123xyz789`
4. Migration completes
5. User clicks "Complete Migration"
6. System deletes migration record (including `secretUUID`)
7. Hash is now irreversible - only user can decrypt folder names

## Database Schema Changes

### New Records

#### Individual Folder Record
```
PK: USER#<userId>
SK: FOLDER#<hashedFolderId>
folderId: <hashedFolderId>
encryptedName: <base64 RSA-encrypted name>
lastUpdatedAt: <ISO-8601 timestamp>
version: <number>
```

#### Individual Label Record
```
PK: USER#<userId>
SK: LABEL#<hashedLabelId>
labelId: <hashedLabelId>
encryptedName: <base64 RSA-encrypted name>
color: <hex color>
lastUpdatedAt: <ISO-8601 timestamp>
version: <number>
```

#### Folder Ordering Record
```
PK: USER#<userId>
SK: FOLDER_ORDER#
folderIds: [<id1>, <id2>, ...]
lastUpdatedAt: <ISO-8601 timestamp>
version: <number>
```

### Modified Records

#### Migration State
```
PK: USER#<userId>
SK: MIGRATION#STATE
secretUUID: <UUID> (NEW - never logged)
... (other fields unchanged)
```

## TODO: Client-Side Changes

The following client-side changes still need to be implemented:

1. **Update Sync Endpoint** (`lambda/api-handler/routes/sync.ts`):
   - Query for individual folder/label records with `lastUpdatedAt > since`
   - Return them in sync response

2. **Update Folder Store** (`web-client/src/store/folderStore.ts`):
   - Change from single blob to individual records
   - Fetch folder ordering separately
   - Decrypt individual folder names

3. **Update Label Store** (`web-client/src/store/labelStore.ts`):
   - Change from single blob to individual records
   - Decrypt individual label names

4. **Update Folder/Label API Routes** (`lambda/api-handler/routes/folders.ts`, `labels.ts`):
   - Add endpoints for individual folder/label CRUD
   - Keep blob endpoints for backward compatibility during transition

## Testing Considerations

- Test with various folder/label names (special characters, unicode, etc.)
- Verify hashing is deterministic (same name → same ID)
- Verify encryption/decryption round-trip
- Test "Complete Migration" button only works when state is 'completed'
- Verify `secretUUID` is never logged
- Test that reserved folders (INBOX, SENT, etc.) bypass hashing

## Backward Compatibility

- No backfill needed (DB is test data only)
- Old blob-based folders/labels will continue to work
- New migration-created folders/labels use new individual record format
- Client will need to handle both formats during transition
