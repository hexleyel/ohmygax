ALTER TABLE `categories`
  ADD COLUMN `prefix_code` VARCHAR(10) NULL;

UPDATE `categories`
SET `prefix_code` = CASE
  WHEN LOWER(`code`) = 'cylinder' OR LOWER(`name`) = 'cylinder' OR LOWER(`name`) = 'lpg' THEN 'CYL'
  WHEN LOWER(`code`) = 'accessory' OR LOWER(`name`) = 'accessory' THEN 'ACC'
  WHEN LOWER(`code`) = 'appliance' OR LOWER(`name`) = 'appliance' THEN 'APP'
  ELSE CONCAT(
    LEFT(COALESCE(NULLIF(REGEXP_REPLACE(UPPER(`name`), '[^A-Z0-9]', ''), ''), 'CAT'), 4),
    LPAD(`category_id`, 6, '0')
  )
END;

ALTER TABLE `categories`
  MODIFY COLUMN `prefix_code` VARCHAR(10) NOT NULL,
  ADD UNIQUE INDEX `categories_prefix_code_key` (`prefix_code`);
