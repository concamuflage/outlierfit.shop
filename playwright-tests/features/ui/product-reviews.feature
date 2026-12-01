@ProductReviews @regression @dev-only
Feature: Verified-purchase product reviews
  Background:
    Given a private product is available for review

  Scenario: Customer A can leave a review only after buying the product
    Given review customer A is created through the signup API
    When I sign in as review customer A
    And I try to leave a review for the product
    Then customer A cannot review the unpurchased product
    When review customer A buys the product
    And review customer A posts a 5-star review "It's a <b>comfortable</b> fit."
    Then the review "It's a <b>comfortable</b> fit." is displayed with 5 stars
    When the review admin replies "Thanks for letting us know how it fits." to "It's a <b>comfortable</b> fit."
    Then a guest can see the store reply "Thanks for letting us know how it fits." under "It's a <b>comfortable</b> fit."

  Scenario: Three buyers' reviews appear with their average rating
    Given review customer A is created through the signup API
    And review customer B is created through the signup API
    And review customer C is created through the signup API
    When review customer A buys the product
    And review customer B buys the product
    And review customer C buys the product
    And review customer A posts a 5-star review "Great fit and fabric."
    And review customer B posts a 4-star review "Comfortable with slightly long sleeves."
    And review customer C posts a 2-star review "The fit was too narrow for me."
    Then the public review section shows an average of "3.7" from 3 reviews
    And the review "Great fit and fabric." is displayed with 5 stars
    And the review "Comfortable with slightly long sleeves." is displayed with 4 stars
    And the review "The fit was too narrow for me." is displayed with 2 stars
