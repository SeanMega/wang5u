-- Ensure the Phase 0 household exists before later migrations write its events.
INSERT INTO households (id, name)
VALUES (
  '00000000-0000-4000-8000-000000000001'::uuid,
  '忘无忧之家'
)
ON CONFLICT (id) DO NOTHING;
