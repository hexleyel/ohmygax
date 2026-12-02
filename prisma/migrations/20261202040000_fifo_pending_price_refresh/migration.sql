UPDATE `products` AS `p`
SET `p`.`pending_base_price` = (
    SELECT `b`.`base_price` FROM `product_stock_batches` AS `b`
    WHERE `b`.`product_id` = `p`.`product_id` AND `b`.`reserve_qty` > 0
    ORDER BY `b`.`received_at`, `b`.`batch_id` LIMIT 1
  ),
  `p`.`pending_selling_price` = (
    SELECT `b`.`selling_price` FROM `product_stock_batches` AS `b`
    WHERE `b`.`product_id` = `p`.`product_id` AND `b`.`reserve_qty` > 0
    ORDER BY `b`.`received_at`, `b`.`batch_id` LIMIT 1
  );
