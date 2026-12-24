-- Subagent reports steered into a running turn were saved as normal user messages, so
-- clients showed them as the user's prompt. Mark them synthetic like every other report.
-- Matched on the report envelope and the footer the daemon appends
-- (genie-core prompts/hidden/subagent_report.md). Data only; no schema change.
UPDATE message SET kind = 'synthetic'
WHERE role = 'user'
  AND kind = 'normal'
  AND EXISTS (
    SELECT 1 FROM part p
    WHERE p.message_id = message.id
      AND p.kind = 'text'
      AND ltrim(json_extract(p.body, '$.text'), ' ' || char(9, 10, 13)) LIKE '<subagent %'
      AND instr(json_extract(p.body, '$.text'),
                'Sent automatically because the subagent finished; it is not a new message from the user.') > 0
  );
