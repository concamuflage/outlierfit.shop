@ReferralLinkCredit @regression @payment @dev-only
Feature: Referral link and store credit
  Scenario: A referred customer earns the referrer credit that can be spent on a later purchase
    Given user A is a verified disposable customer
    When I retrieve user A's referral link through the API
    And user B follows the referral link as a guest
    And I sign in as user B through the API
    And I add a "Shirts" product to the cart
    And I wait for the test item to be saved in the cart
    And I view the cart from the drawer
    Then user A's referral code should be filled in automatically
    And the referral checkout total should be $38.94 including the $5.00 discount
    When I review checkout
    And I add the new customer's shipping address
    And I start a verified test-mode Stripe Checkout session
    Then Stripe should charge $38.94 after the $5.00 referral discount
    When I pay using the successful Stripe test card
    Then the webhook should create a paid order and invoice link
    And the paid order should be linked to the consumed referral
    When I switch to user A through API login and open Referrals
    Then user A should see $0.00 in available store credit
    When the admin records a qualifying delivery for user B's order through the API
    And user A reloads their profile and opens Referrals
    Then user A should see $5.00 in available store credit
    When I add a "Shirts" product to the cart
    And I view the cart from the drawer
    And user A applies the $5.00 store credit at checkout
    Then the store-credit checkout total should be $38.94
    When I review checkout
    And I add the new customer's shipping address
    And I start a verified test-mode Stripe Checkout session
    Then Stripe should charge $38.94 after the $5.00 store credit
    When I pay using the successful Stripe test card
    Then the webhook should create a paid order and invoice link
    And user A's invoice should reflect the $5.00 store credit and a $38.94 total
