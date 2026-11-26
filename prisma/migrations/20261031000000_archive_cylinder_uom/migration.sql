-- LPG remains in the cylinder product category, but its measurement unit is kg.
INSERT INTO `uoms` (`code`, `name`, `status`)
VALUES ('kg', 'Kilogram', 'active')
ON DUPLICATE KEY UPDATE `status` = 'active';

UPDATE `products`
SET `uom` = 'kg'
WHERE LOWER(`uom`) = 'cylinder';

UPDATE `uoms`
SET `status` = 'archived'
WHERE LOWER(`code`) = 'cylinder';
