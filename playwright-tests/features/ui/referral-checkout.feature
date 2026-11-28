@ReferralCheckout @regression @payment @mail
Feature: Referral checkout
  Scenario: User B buys with user A's referral code and receives the correct invoice
    Given users A and B are registered and verified through the API
    When I retrieve user A's referral code through the API
    And I sign in as user B through the API
    And I add a "Shirts" product to the cart
    And I view the cart from the drawer
    And I apply user A's referral code at checkout
    Then the referral checkout total should be $38.94 including the $5.00 discount
    When I review checkout
    And I add the new customer's shipping address
    And I start a verified test-mode Stripe Checkout session
    Then Stripe should charge $38.94 after the $5.00 referral discount
    When I pay using the successful Stripe test card
    Then the webhook should create a paid order and invoice link
    And the paid order should be linked to the consumed referral
    And user B's invoice should show user A's referral code, a $5.00 discount, and a $38.94 total
