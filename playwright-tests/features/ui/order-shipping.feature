@OrderShipping @regression @mail @dev-only
Feature: Order shipping updates
  Scenario: A customer sees the shipment and receives a tracking email after the admin ships their order
    Given a new customer places an order through the API
    When the shipping admin opens the Orders dashboard
    Then the admin sees the customer's paid, unshipped order
    When the admin marks that order shipped with "UPS" tracking "1Z999AA10123456784"
    And the shipping customer signs in through the API
    Then the customer sees the shipped order and its tracking information
    And the customer's shipment email contains the same tracking information
