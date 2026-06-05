drop database stratagem;
CREATE DATABASE IF NOT EXISTS stratagem;
USE stratagem;

CREATE TABLE IF NOT EXISTS users (
    id            INT AUTO_INCREMENT PRIMARY KEY,
    user_id       VARCHAR(50) NOT NULL UNIQUE,   -- same as userId in Node backend
    email         VARCHAR(120),
    password_hash VARCHAR(255) NOT NULL,
    role          ENUM('user','admin') NOT NULL DEFAULT 'user',
    created_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS wallets (
    user_id    INT PRIMARY KEY,                         -- FK to users.id
    balance    DECIMAL(15,2) NOT NULL DEFAULT 0.00,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_wallet_user FOREIGN KEY (user_id) REFERENCES users(id)
        ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS companies (
    id             INT AUTO_INCREMENT PRIMARY KEY,
    symbol         VARCHAR(16) NOT NULL UNIQUE,
    name           VARCHAR(150) NOT NULL,
    sector         VARCHAR(80),
    current_price  DECIMAL(10,2) NOT NULL,
    previous_close DECIMAL(10,2) NOT NULL,
    is_active      TINYINT(1) NOT NULL DEFAULT 1,
    created_at     TIMESTAMP DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS price_history (
    id           BIGINT AUTO_INCREMENT PRIMARY KEY,
    company_id   INT NOT NULL,
    old_price    DECIMAL(10,2) NOT NULL,
    new_price    DECIMAL(10,2) NOT NULL,
    changed_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_ph_company FOREIGN KEY (company_id) REFERENCES companies(id)
        ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS holdings (
    id            BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id       INT NOT NULL,
    company_id    INT NOT NULL,
    quantity      INT NOT NULL,
    avg_buy_price DECIMAL(10,2) NOT NULL,
    updated_at    TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    CONSTRAINT fk_hold_user    FOREIGN KEY (user_id)    REFERENCES users(id)     ON DELETE CASCADE,
    CONSTRAINT fk_hold_company FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE,
    CONSTRAINT uc_user_company UNIQUE (user_id, company_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS orders (
    id           BIGINT AUTO_INCREMENT PRIMARY KEY,
    user_id      INT NOT NULL,
    company_id   INT NOT NULL,
    side         ENUM('BUY','SELL') NOT NULL,
    quantity     INT NOT NULL,
    price        DECIMAL(10,2) NOT NULL,   -- execution price (simplified)
    status       ENUM('PENDING','EXECUTED','CANCELLED') DEFAULT 'EXECUTED',
    created_at   TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    executed_at  TIMESTAMP NULL,
    -- IMPORTANT CHANGE: Added ON DELETE CASCADE to maintain integrity when a company is deleted
    CONSTRAINT fk_ord_user    FOREIGN KEY (user_id)    REFERENCES users(id),
    CONSTRAINT fk_ord_company FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE 
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS transactions (
    id           BIGINT AUTO_INCREMENT PRIMARY KEY,
    order_id     BIGINT NOT NULL,
    user_id      INT NOT NULL,
    company_id   INT NOT NULL,
    side         ENUM('BUY','SELL') NOT NULL,
    quantity     INT NOT NULL,
    price        DECIMAL(10,2) NOT NULL,
    gross_amount DECIMAL(15,2) NOT NULL,
    charges      DECIMAL(15,2) NOT NULL DEFAULT 0.00,
    net_amount   DECIMAL(15,2) NOT NULL,
    txn_time     TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT fk_txn_order FOREIGN KEY (order_id) REFERENCES orders(id),
    CONSTRAINT fk_txn_user  FOREIGN KEY (user_id) REFERENCES users(id),
    CONSTRAINT fk_txn_company FOREIGN KEY (company_id) REFERENCES companies(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;


INSERT INTO companies(symbol, name, sector, current_price, previous_close)
VALUES
 ('TCS','Tata Consultancy Services','Technology',3500.00,3450.00),
 ('RELIANCE','Reliance Industries Ltd','Energy',2800.00,2750.00),
 ('HDFC','HDFC Bank Ltd','Finance',1600.00,1590.00),
 ('INFY','Infosys Ltd','Technology',1500.00,1435.00)
ON DUPLICATE KEY UPDATE
  current_price = VALUES(current_price),
  previous_close = VALUES(previous_close);

INSERT INTO users(user_id, email, password_hash, role)
VALUES ('admin1','admin@stratagem.com','101010','admin')
ON DUPLICATE KEY UPDATE email = VALUES(email);

INSERT INTO wallets(user_id, balance)
SELECT u.id, 1000000.00
FROM users u
LEFT JOIN wallets w ON w.user_id = u.id
WHERE u.user_id = 'admin1' AND w.user_id IS NULL;

/* TRIGGERS */

/* Create wallet automatically after new user insert */
DELIMITER $$

CREATE TRIGGER trg_after_user_insert
AFTER INSERT ON users
FOR EACH ROW
BEGIN
    INSERT INTO wallets(user_id, balance)
    VALUES (NEW.id, 0.00);
END$$

DELIMITER ;

/* Log price changes for companies */
DELIMITER $$

CREATE TRIGGER trg_log_price_change
AFTER UPDATE ON companies
FOR EACH ROW
BEGIN
    IF NEW.current_price <> OLD.current_price THEN
        INSERT INTO price_history(company_id, old_price, new_price)
        VALUES (OLD.id, OLD.current_price, NEW.current_price);
    END IF;
END$$

DELIMITER ;

/* VIEWS */

/* Holding snapshot per stock per user */
CREATE OR REPLACE VIEW v_holding_snapshot AS
SELECT
    h.user_id,
    h.company_id,
    c.symbol,
    c.name,
    h.quantity,
    h.avg_buy_price,
    c.current_price,
    (h.quantity * c.current_price)               AS market_value,
    (h.quantity * h.avg_buy_price)               AS cost_value,
    (h.quantity * (c.current_price - h.avg_buy_price)) AS unrealized_pl
FROM holdings h
JOIN companies c ON c.id = h.company_id;

/* Portfolio summary per user */
CREATE OR REPLACE VIEW v_portfolio_summary AS
SELECT
    user_id,
    SUM(market_value)   AS total_market_value,
    SUM(cost_value)     AS total_cost_value,
    SUM(unrealized_pl)  AS total_unrealized_pl
FROM v_holding_snapshot
GROUP BY user_id;

/* STORED PROCEDURE*/

DELIMITER $$
CREATE PROCEDURE sp_place_order (
    IN p_user_id   INT,
    IN p_symbol    VARCHAR(16),
    IN p_side      VARCHAR(4),   
    IN p_quantity  INT
)
BEGIN
    DECLARE v_company_id INT;
    DECLARE v_price      DECIMAL(10,2);
    DECLARE v_wallet     DECIMAL(15,2);
    DECLARE v_holding_qty INT DEFAULT 0;
    DECLARE v_avg_buy     DECIMAL(10,2) DEFAULT 0;
    DECLARE v_cost        DECIMAL(15,2);
    DECLARE v_holding_found BOOLEAN DEFAULT FALSE; 

    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
        ROLLBACK;
    END;
    DECLARE CONTINUE HANDLER FOR NOT FOUND SET v_holding_found = FALSE;


    SET p_side = UPPER(p_side);

    START TRANSACTION;
    
    SELECT id, current_price INTO v_company_id, v_price
    FROM companies
    WHERE symbol = p_symbol AND is_active = 1
    LIMIT 1
    FOR UPDATE;

    IF v_company_id IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Invalid stock symbol.';
    END IF;

    SET v_cost = v_price * p_quantity;

    SELECT balance INTO v_wallet
    FROM wallets
    WHERE user_id = p_user_id
    FOR UPDATE;

    IF p_side = 'BUY' THEN
        IF v_wallet < v_cost THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Insufficient wallet balance.';
        END IF;
        UPDATE wallets
        SET balance = balance - v_cost
        WHERE user_id = p_user_id;
    END IF;

    SET v_holding_found = TRUE; 
    SELECT quantity, avg_buy_price
    INTO v_holding_qty, v_avg_buy
    FROM holdings
    WHERE user_id = p_user_id AND company_id = v_company_id
    LIMIT 1
    FOR UPDATE;
    
    IF v_holding_found = FALSE THEN
        SET v_holding_qty = 0;
        SET v_avg_buy = 0;
    END IF;


    IF p_side = 'SELL' THEN
        IF v_holding_qty < p_quantity THEN
            SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Not enough shares to sell.';
        END IF;
        UPDATE wallets
        SET balance = balance + v_cost
        WHERE user_id = p_user_id;
    END IF;

    INSERT INTO orders(user_id, company_id, side, quantity, price, status, executed_at)
    VALUES (p_user_id, v_company_id, p_side, p_quantity, v_price, 'EXECUTED', NOW());

    INSERT INTO transactions(order_id, user_id, company_id, side, quantity, price,
                             gross_amount, charges, net_amount)
    VALUES (LAST_INSERT_ID(), p_user_id, v_company_id, p_side, p_quantity, v_price,
            v_cost, 0.00, v_cost);

    IF p_side = 'BUY' THEN
        IF v_holding_found = FALSE THEN
            INSERT INTO holdings(user_id, company_id, quantity, avg_buy_price)
            VALUES (p_user_id, v_company_id, p_quantity, v_price);
        ELSE
            UPDATE holdings
            SET quantity      = v_holding_qty + p_quantity,
                avg_buy_price = ((v_holding_qty * v_avg_buy) + v_cost) / (v_holding_qty + p_quantity)
            WHERE user_id = p_user_id AND company_id = v_company_id;
        END IF;
    ELSE
        UPDATE holdings
        SET quantity = v_holding_qty - p_quantity
        WHERE user_id = p_user_id AND company_id = v_company_id;
        DELETE FROM holdings
        WHERE user_id = p_user_id AND company_id = v_company_id AND quantity = 0;
    END IF;

    COMMIT;
END$$

DELIMITER ;

-- Realized P&L of a user
-- SELECT
--   SUM(
--     CASE WHEN side = 'SELL' THEN net_amount   
--          WHEN side = 'BUY'  THEN -net_amount  
--     END
--   ) AS realized_pl
-- FROM transactions
-- WHERE user_id = <USER_ID>;