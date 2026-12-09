-- A PSČ that requires a domestic address may also refuse a clearly foreign one for good instead
-- of stopping the final click once. Off by default; only together with the domestic guard.
ALTER TABLE app.integration_fields
  ADD COLUMN block_foreign_address boolean NOT NULL DEFAULT false;

ALTER TABLE app.integration_fields
  ADD CONSTRAINT integration_fields_block_foreign_address_check CHECK (
    NOT block_foreign_address OR require_domestic_address
  );
